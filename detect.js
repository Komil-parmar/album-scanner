/* Photo border detection + sub-pixel edge refinement.
   Pure geometry: no colour/contrast "enhancement" is ever applied to the pixels you keep. */
(function (global) {
  'use strict';
  const D = {};

  /* ---------- small geometry helpers ---------- */
  function dist(a, b) { return Math.hypot(a[0] - b[0], a[1] - b[1]); }
  function polyArea(p) {
    let s = 0;
    for (let i = 0; i < p.length; i++) { const a = p[i], b = p[(i + 1) % p.length]; s += a[0] * b[1] - b[0] * a[1]; }
    return Math.abs(s) / 2;
  }
  // order 4 points clockwise starting from the top-left-most (min x+y)
  function orderPts(p) {
    const cx = p.reduce((s, q) => s + q[0], 0) / 4, cy = p.reduce((s, q) => s + q[1], 0) / 4;
    const q = p.map(v => v.slice()).sort((a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx));
    let k = 0, best = Infinity;
    q.forEach((v, i) => { const s = v[0] + v[1]; if (s < best) { best = s; k = i; } });
    return [q[k], q[(k + 1) % 4], q[(k + 2) % 4], q[(k + 3) % 4]];
  }
  function angleAt(a, b, c) { // angle at b in degrees
    const v1 = [a[0] - b[0], a[1] - b[1]], v2 = [c[0] - b[0], c[1] - b[1]];
    const d = (v1[0] * v2[0] + v1[1] * v2[1]) / (Math.hypot(...v1) * Math.hypot(...v2) + 1e-9);
    return Math.acos(Math.max(-1, Math.min(1, d))) * 180 / Math.PI;
  }
  function isConvex(p) {
    let sign = 0;
    for (let i = 0; i < 4; i++) {
      const a = p[i], b = p[(i + 1) % 4], c = p[(i + 2) % 4];
      const cr = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
      if (cr === 0) return false;
      if (sign === 0) sign = Math.sign(cr); else if (Math.sign(cr) !== sign) return false;
    }
    return true;
  }
  function validateQuad(p, W, H, o) {
    if (!isConvex(p)) return 0;
    const area = polyArea(p), fa = area / (W * H);
    if (fa < o.minArea || fa > o.maxArea) return 0;
    const mx = o.margin * W, my = o.margin * H;
    for (const q of p) if (q[0] < mx || q[1] < my || q[0] > W - mx || q[1] > H - my) return 0;
    let angScore = 1;
    for (let i = 0; i < 4; i++) {
      const a = angleAt(p[(i + 3) % 4], p[i], p[(i + 1) % 4]);
      if (a < 55 || a > 125) return 0;
      angScore *= 1 - Math.min(Math.abs(a - 90), 35) / 100;
    }
    const e = [dist(p[0], p[1]), dist(p[1], p[2]), dist(p[2], p[3]), dist(p[3], p[0])];
    if (Math.min(e[0], e[2]) / Math.max(e[0], e[2]) < 0.5 || Math.min(e[1], e[3]) / Math.max(e[1], e[3]) < 0.5) return 0;
    return fa * angScore;
  }

  /* ---------- quad from straight sides (for outlines broken by fingers) ---------- */
  // Simplify the outline into straight segments, merge collinear pieces into lines, then try
  // combinations of 4 lines. A side counts only if edge pieces cover much of it and do not run
  // far past its corners (that rejects long straight lines of a tablecloth or floor pattern).
  function lineX(l1, l2) { return intersect({ p: l1.p, d: l1.d }, { p: l2.p, d: l2.d }); }
  function quadFromSides(cv, c, W, H, o) {
    const ap = new cv.Mat();
    cv.approxPolyDP(c, ap, Math.max(1.5, 0.004 * Math.hypot(W, H)), true);
    const n = ap.rows, P = [];
    for (let k = 0; k < n; k++) P.push([ap.data32S[k * 2], ap.data32S[k * 2 + 1]]);
    ap.delete();
    if (n < 4 || n > 600) return null;
    const minLen = 0.05 * Math.min(W, H);
    const segs = [];
    for (let k = 0; k < n; k++) {
      const a = P[k], b = P[(k + 1) % n], L = dist(a, b);
      if (L < minLen) continue;
      let th = Math.atan2(b[1] - a[1], b[0] - a[0]);
      if (th < 0) th += Math.PI; if (th >= Math.PI) th -= Math.PI;
      segs.push({ a, b, L, th });
    }
    if (segs.length < 4) return null;
    segs.sort((x, y) => y.L - x.L);
    const rtol = Math.max(4, 0.016 * Math.min(W, H)), atol = 4 * Math.PI / 180;
    const lines = [];
    for (const s of segs) {
      const mx = (s.a[0] + s.b[0]) / 2, my = (s.a[1] + s.b[1]) / 2;
      let hit = null;
      for (const l of lines) {
        let dth = Math.abs(s.th - l.th); dth = Math.min(dth, Math.PI - dth);
        if (dth > atol) continue;
        if (Math.abs((mx - l.p[0]) * l.n[0] + (my - l.p[1]) * l.n[1]) < rtol) { hit = l; break; }
      }
      if (hit) { hit.segs.push(s); hit.sup += s.L; }
      else { const d = [Math.cos(s.th), Math.sin(s.th)]; lines.push({ th: s.th, p: [mx, my], d, n: [-d[1], d[0]], segs: [s], sup: s.L }); }
    }
    lines.sort((x, y) => y.sup - x.sup);
    const L8 = lines.slice(0, 8);
    if (L8.length < 4) return null;
    const angD = (x, y) => { const t = Math.abs(x.th - y.th); return Math.min(t, Math.PI - t) * 180 / Math.PI; };
    // fraction of side P->Q covered by the line's segments, and how far they overshoot its ends
    function cover(l, P0, Q0) {
      const L = dist(P0, Q0); if (L < 1) return null;
      const u = [(Q0[0] - P0[0]) / L, (Q0[1] - P0[1]) / L], iv = [];
      let over = 0;
      for (const s of l.segs) {
        let t1 = (s.a[0] - P0[0]) * u[0] + (s.a[1] - P0[1]) * u[1], t2 = (s.b[0] - P0[0]) * u[0] + (s.b[1] - P0[1]) * u[1];
        if (t1 > t2) { const t = t1; t1 = t2; t2 = t; }
        over += Math.max(0, -t1 - 0.04 * L) + Math.max(0, t2 - 1.04 * L);
        const a = Math.max(0, t1), b = Math.min(L, t2);
        if (b > a) iv.push([a, b]);
      }
      iv.sort((x, y) => x[0] - y[0]);
      let cov = 0, end = -1;
      for (const [a, b] of iv) { if (b <= end) continue; cov += b - Math.max(a, end); end = b; }
      return { cov: cov / L, over: over / L };
    }
    let best = null;
    const pairings = [[[0, 1], [2, 3]], [[0, 2], [1, 3]], [[0, 3], [1, 2]]];
    for (let i0 = 0; i0 < L8.length; i0++) for (let i1 = i0 + 1; i1 < L8.length; i1++)
      for (let i2 = i1 + 1; i2 < L8.length; i2++) for (let i3 = i2 + 1; i3 < L8.length; i3++) {
        const G = [L8[i0], L8[i1], L8[i2], L8[i3]];
        for (const [[a1, a2], [b1, b2]] of pairings) {
          const A1 = G[a1], A2 = G[a2], B1 = G[b1], B2 = G[b2];
          if (angD(A1, A2) > 30 || angD(B1, B2) > 30) continue;
          if (angD(A1, B1) < 50 || angD(A1, B2) < 50 || angD(A2, B1) < 50 || angD(A2, B2) < 50) continue;
          const c11 = lineX(A1, B1), c12 = lineX(A1, B2), c22 = lineX(A2, B2), c21 = lineX(A2, B1);
          if (!c11 || !c12 || !c22 || !c21) continue;
          const sides = [cover(A1, c11, c12), cover(B2, c12, c22), cover(A2, c22, c21), cover(B1, c21, c11)];
          if (sides.some((s) => !s || s.cov < 0.35 || s.over > 0.3)) continue;
          const mean = sides.reduce((s, x) => s + x.cov, 0) / 4;
          if (mean < 0.6) continue;
          const q = orderPts([c11, c12, c22, c21]);
          const v = validateQuad(q, W, H, o);
          if (v <= 0) continue;
          const score = v * mean * mean * 0.9; // slight preference for a clean closed outline
          if (!best || score > best.score) best = { quad: q, score };
        }
      }
    return best;
  }

  function histMedian(h, n) {
    if (!n) return 128;
    let acc = 0;
    for (let v = 0; v < 256; v++) { acc += h[v]; if (acc * 2 >= n) return v; }
    return 128;
  }

  /* ---------- live detection with OpenCV ---------- */
  const DEFAULTS = { minArea: 0.08, maxArea: 0.97, margin: 0.006 };

  D.detect = function (cv, rgba, opts) {
    const o = Object.assign({}, DEFAULTS, opts || {});
    const W = rgba.cols, H = rgba.rows;
    const garbage = [];
    const M = (m) => { garbage.push(m); return m; };
    let best = null;
    try {
      const gray = M(new cv.Mat());
      cv.cvtColor(rgba, gray, cv.COLOR_RGBA2GRAY);
      const blur = M(new cv.Mat());
      cv.GaussianBlur(gray, blur, new cv.Size(5, 5), 0);

      // median for auto-Canny
      const hist = new Uint32Array(256); let ns = 0;
      for (let i = 0; i < blur.data.length; i += 7) { hist[blur.data[i]]++; ns++; }
      const med = histMedian(hist, ns);

      const k3 = M(cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(3, 3)));
      const k5 = M(cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(5, 5)));
      const masks = [];

      // A: auto Canny
      {
        const e = M(new cv.Mat());
        cv.Canny(blur, e, Math.max(8, 0.55 * med), Math.max(30, 1.3 * med));
        cv.dilate(e, e, k3, new cv.Point(-1, -1), 2);
        cv.morphologyEx(e, e, cv.MORPH_CLOSE, k5);
        masks.push(['canny', e]);
      }
      // B: soft Canny (low-contrast edges)
      {
        const e = M(new cv.Mat());
        cv.Canny(blur, e, 12, 40);
        cv.dilate(e, e, k3, new cv.Point(-1, -1), 2);
        cv.morphologyEx(e, e, cv.MORPH_CLOSE, k5);
        masks.push(['soft', e]);
      }
      // C: colour distance from the background (estimated from the frame border ring)
      {
        const rgb = M(new cv.Mat());
        cv.cvtColor(rgba, rgb, cv.COLOR_RGBA2RGB);
        const lab = M(new cv.Mat());
        cv.cvtColor(rgb, lab, cv.COLOR_RGB2Lab);
        const ring = Math.max(2, Math.round(Math.min(W, H) * 0.03));
        const hs = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)], ld = lab.data;
        let nr = 0;
        for (let y = 0; y < H; y += 2) {
          const full = y < ring || y >= H - ring;
          for (let x = 0; x < W; x += full ? 2 : 1) {
            if (!full && x >= ring && x < W - ring) { x = W - ring - 1; continue; }
            const i = (y * W + x) * 3;
            hs[0][ld[i]]++; hs[1][ld[i + 1]]++; hs[2][ld[i + 2]]++; nr++;
          }
        }
        const med3 = hs.map((h) => histMedian(h, nr));
        const bg = M(new cv.Mat(H, W, cv.CV_8UC3, new cv.Scalar(med3[0], med3[1], med3[2])));
        const diff = M(new cv.Mat());
        cv.absdiff(lab, bg, diff);
        const planes = M(new cv.MatVector());
        cv.split(diff, planes);
        // MatVector.get() returns a new Mat that holds a reference to the plane's pixels:
        // each one must be deleted too, or ~0.7 MB leaks per camera frame.
        const p0 = M(planes.get(0)), p1 = M(planes.get(1)), p2 = M(planes.get(2));
        const dsum = M(new cv.Mat());
        // weight lightness a bit less than chroma
        cv.addWeighted(p0, 0.6, p1, 1.0, 0, dsum);
        const t2 = M(new cv.Mat());
        cv.addWeighted(dsum, 1.0, p2, 1.0, 0, t2);
        cv.GaussianBlur(t2, t2, new cv.Size(5, 5), 0);
        const m = M(new cv.Mat());
        cv.threshold(t2, m, 0, 255, cv.THRESH_BINARY | cv.THRESH_OTSU);
        cv.morphologyEx(m, m, cv.MORPH_CLOSE, k5, new cv.Point(-1, -1), 2);
        cv.morphologyEx(m, m, cv.MORPH_OPEN, k5);
        masks.push(['bgdiff', m]);
      }
      // D: Otsu on brightness, both polarities
      {
        const m = M(new cv.Mat());
        cv.threshold(blur, m, 0, 255, cv.THRESH_BINARY | cv.THRESH_OTSU);
        cv.morphologyEx(m, m, cv.MORPH_CLOSE, k5, new cv.Point(-1, -1), 2);
        cv.morphologyEx(m, m, cv.MORPH_OPEN, k5);
        masks.push(['otsu', m]);
        const mi = M(new cv.Mat());
        cv.bitwise_not(m, mi);
        masks.push(['otsu-inv', mi]);
      }

      // E: the same masks with thin things (fingers holding the photo, a thumb over the edge)
      //    cut away. Fill each outline, then "open" it with a big kernel: anything narrower than
      //    the kernel that sticks out of the photo disappears, the photo itself stays.
      //    The opening runs on a 1/4-size copy (a big kernel at full size is slow in WebAssembly);
      //    the result is then ANDed with the full-size mask so the photo's own edges stay exact.
      {
        const sw = Math.max(16, Math.round(W / 4)), sh = Math.max(16, Math.round(H / 4));
        const kk = Math.max(3, Math.round(Math.min(sw, sh) * 0.14)) | 1;
        const kb = M(cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(kk, kk)));
        for (const [name, mask] of masks.filter((m) => m[0] === 'canny' || m[0] === 'bgdiff' || m[0] === 'otsu')) {
          const cs = M(new cv.MatVector()), hh = M(new cv.Mat());
          cv.findContours(mask, cs, hh, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
          const filled = M(cv.Mat.zeros(H, W, cv.CV_8UC1));
          cv.drawContours(filled, cs, -1, new cv.Scalar(255), cv.FILLED);
          const small = M(new cv.Mat()), big = M(new cv.Mat());
          cv.resize(filled, small, new cv.Size(sw, sh), 0, 0, cv.INTER_AREA);
          cv.threshold(small, small, 127, 255, cv.THRESH_BINARY);
          cv.morphologyEx(small, small, cv.MORPH_OPEN, kb);
          cv.dilate(small, small, k3);
          cv.resize(small, big, new cv.Size(W, H), 0, 0, cv.INTER_LINEAR);
          cv.threshold(big, big, 127, 255, cv.THRESH_BINARY);
          cv.bitwise_and(filled, big, filled);
          masks.push([name + '+open', filled]);
        }
      }

      for (const [name, mask] of masks) {
        if (o.onMask) o.onMask(name, mask);
        const contours = M(new cv.MatVector()), hier = M(new cv.Mat());
        cv.findContours(mask, contours, hier, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
        for (let i = 0; i < contours.size(); i++) {
          const c = contours.get(i);
          const hull = new cv.Mat();
          cv.convexHull(c, hull, false, true);
          const hullA = cv.contourArea(hull);
          if (hullA < o.minArea * W * H) { hull.delete(); c.delete(); continue; }
          let pts = null;
          if (cv.contourArea(c) >= o.minArea * W * H) {
            const peri = cv.arcLength(hull, true);
            for (const eps of [0.01, 0.015, 0.02, 0.03, 0.04, 0.055]) {
              const ap = new cv.Mat();
              cv.approxPolyDP(hull, ap, eps * peri, true);
              if (ap.rows === 4) { pts = []; for (let k = 0; k < 4; k++) pts.push([ap.data32S[k * 2], ap.data32S[k * 2 + 1]]); ap.delete(); break; }
              ap.delete();
            }
            if (!pts) { // rounded-corner photo: accept a tight min-area rectangle
              const rr = cv.minAreaRect(hull);
              const rA = rr.size.width * rr.size.height;
              if (rA > 0 && hullA / rA > 0.9) {
                const v = cv.RotatedRect.points(rr);
                pts = v.map(p => [p.x, p.y]);
              }
            }
          }
          // Edge outlines broken by a finger or thumb: rebuild the photo from its 4 straight sides.
          const lq = quadFromSides(cv, c, W, H, o);
          hull.delete(); c.delete();
          if (lq && (!best || lq.score > best.score)) best = { quad: lq.quad, score: lq.score, strategy: name + '+sides' };
          if (!pts) continue;
          pts = orderPts(pts);
          const v = validateQuad(pts, W, H, o);
          if (v <= 0) continue;
          const tight = Math.min(polyArea(pts), hullA) / Math.max(polyArea(pts), hullA);
          // the finger-removal masks can shave a corner, so they only win when clearly better
          const score = v * tight * tight * (name.endsWith('+open') ? 0.92 : 1);
          if (!best || score > best.score) best = { quad: pts, score, strategy: name };
        }
      }
    } finally {
      garbage.forEach(m => { try { m.delete(); } catch (e) { } });
    }
    return best;
  };

  /* ---------- sub-pixel edge refinement (line fit on each side) ---------- */
  // gray: Uint8 array (w*h). quad in same pixel space. Returns refined quad (or original on failure).
  function bilinear(g, w, h, x, y) {
    if (x < 0 || y < 0 || x > w - 1.001 || y > h - 1.001) return null;
    const x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0, i = y0 * w + x0;
    return (g[i] * (1 - fx) + g[i + 1] * fx) * (1 - fy) + (g[i + w] * (1 - fx) + g[i + w + 1] * fx) * fy;
  }
  function fitLine(pts) { // total least squares with trimmed re-weighting -> {p:[x,y], d:[dx,dy]}
    let use = pts;
    let res = null;
    for (let it = 0; it < 5; it++) {
      const n = use.length; if (n < 6) return null;
      let mx = 0, my = 0; use.forEach(q => { mx += q[0]; my += q[1]; }); mx /= n; my /= n;
      let sxx = 0, sxy = 0, syy = 0;
      use.forEach(q => { const dx = q[0] - mx, dy = q[1] - my; sxx += dx * dx; sxy += dx * dy; syy += dy * dy; });
      const th = 0.5 * Math.atan2(2 * sxy, sxx - syy);
      const d = [Math.cos(th), Math.sin(th)];
      res = { p: [mx, my], d };
      const r = pts.map(q => Math.abs((q[0] - mx) * -d[1] + (q[1] - my) * d[0]));
      const sorted = r.slice().sort((a, b) => a - b);
      const thr = Math.max(0.6, 2.2 * sorted[sorted.length >> 1]);
      use = pts.filter((q, i) => r[i] <= thr);
    }
    return res;
  }
  function intersect(l1, l2) {
    const det = l1.d[0] * -l2.d[1] - l1.d[1] * -l2.d[0];
    if (Math.abs(det) < 1e-6) return null;
    const bx = l2.p[0] - l1.p[0], by = l2.p[1] - l1.p[1];
    const t = (bx * -l2.d[1] - by * -l2.d[0]) / det;
    return [l1.p[0] + t * l1.d[0], l1.p[1] + t * l1.d[1]];
  }
  function refinePass(gray, w, h, quad, bandFrac) {
    const band = Math.max(4, Math.round(bandFrac * Math.min(w, h)));
    const cx = quad.reduce((s, q) => s + q[0], 0) / 4, cy = quad.reduce((s, q) => s + q[1], 0) / 4;
    const lines = [];
    for (let e = 0; e < 4; e++) {
      const a = quad[e], b = quad[(e + 1) % 4];
      const L = dist(a, b);
      let tx = (b[0] - a[0]) / L, ty = (b[1] - a[1]) / L;
      let nx = -ty, ny = tx;
      const mxp = (a[0] + b[0]) / 2, myp = (a[1] + b[1]) / 2;
      if ((mxp - cx) * nx + (myp - cy) * ny < 0) { nx = -nx; ny = -ny; } // outward normal
      const pts = [];
      const N = Math.max(24, Math.min(160, Math.round(L / 6)));
      for (let i = 0; i < N; i++) {
        const u = 0.08 + 0.84 * (i / (N - 1));     // stay away from corners
        const px = a[0] + (b[0] - a[0]) * u, py = a[1] + (b[1] - a[1]) * u;
        // average the profile over a short tangent window for noise robustness
        const prof = new Float32Array(2 * band + 3);
        let ok = true;
        for (let t = -band - 1; t <= band + 1 && ok; t++) {
          let s = 0, c = 0;
          for (let k = -2; k <= 2; k++) {
            const v = bilinear(gray, w, h, px + nx * t + tx * k, py + ny * t + ty * k);
            if (v === null) { ok = false; break; }
            s += v; c++;
          }
          prof[t + band + 1] = s / c;
        }
        if (!ok) continue;
        const g = new Float32Array(2 * band + 1);
        let m = 0;
        for (let t = 0; t <= 2 * band; t++) { g[t] = Math.abs(prof[t + 2] - prof[t]); if (g[t] > m) m = g[t]; }
        if (m < 6) continue; // no real edge here
        // outermost strong local maximum
        let pick = -1;
        for (let t = 2 * band - 1; t >= 1; t--) if (g[t] >= 0.55 * m && g[t] >= g[t - 1] && g[t] >= g[t + 1]) { pick = t; break; }
        if (pick < 0) continue;
        // parabolic sub-pixel
        const den = g[pick - 1] - 2 * g[pick] + g[pick + 1];
        const off = den < 0 ? 0.5 * (g[pick - 1] - g[pick + 1]) / den : 0;
        const tt = pick - band + off;
        pts.push([px + nx * tt, py + ny * tt]);
      }
      const ln = fitLine(pts);
      if (!ln) return null;
      lines.push(ln);
    }
    const out = [];
    const tol = 0.05 * Math.hypot(w, h);
    for (let i = 0; i < 4; i++) {
      const p = intersect(lines[(i + 3) % 4], lines[i]);
      if (!p || dist(p, quad[i]) > tol) return null;
      out.push(p);
    }
    return out;
  }
  // two passes: wide band to catch the live-detection bias, then a tight band for precision
  D.refine = function (gray, w, h, quad) {
    const a = refinePass(gray, w, h, quad, 0.024);
    if (!a) return null;
    const b = refinePass(gray, w, h, a, 0.006);
    return b || a;
  };

  D.orderPts = orderPts;
  D.polyArea = polyArea;
  D.dist = dist;
  global.Detector = D;
})(typeof window !== 'undefined' ? window : globalThis);
