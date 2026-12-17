/* Album Scanner — runs entirely on your phone. No uploads, no accounts, no subscription. */
(function () {
  'use strict';
  const $ = (s) => document.querySelector(s);
  const D = window.Detector;
  const dist = D.dist;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const toBlob = (c, type, q) => new Promise((r) => c.toBlob(r, type || 'image/jpeg', q == null ? 0.95 : q));
  const pad = (n, k) => String(n).padStart(k || 4, '0');

  /* ================= settings ================= */
  const settings = Object.assign({ auto: true, steady: 'normal', quality: 'max', sound: true, frames: false }, (() => {
    try { return JSON.parse(localStorage.getItem('as_settings') || '{}'); } catch (e) { return {}; }
  })());
  const saveSettings = () => { try { localStorage.setItem('as_settings', JSON.stringify(settings)); } catch (e) { } };

  /* ================= tiny UI helpers ================= */
  let toastT;
  function toast(msg, ms) {
    const t = $('#toast'); t.textContent = msg; t.style.display = 'block';
    clearTimeout(toastT); toastT = setTimeout(() => (t.style.display = 'none'), ms || 2200);
  }
  let actx;
  function beep() {
    if (!settings.sound) return;
    try { navigator.vibrate && navigator.vibrate(35); } catch (e) { }
    try {
      actx = actx || new (window.AudioContext || window.webkitAudioContext)();
      const o = actx.createOscillator(), g = actx.createGain();
      o.frequency.value = 1040; g.gain.value = 0.08; o.connect(g); g.connect(actx.destination);
      o.start(); o.stop(actx.currentTime + 0.07);
    } catch (e) { }
  }

  /* ================= IndexedDB ================= */
  const DB = (() => {
    let db;
    const rq = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    return {
      async open() {
        db = await new Promise((res, rej) => {
          const r = indexedDB.open('albumscan', 1);
          r.onupgradeneeded = () => { const d = r.result; d.createObjectStore('meta', { keyPath: 'id', autoIncrement: true }); d.createObjectStore('orig'); };
          r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
        });
      },
      async add(meta, blob) {
        const t = db.transaction(['meta', 'orig'], 'readwrite');
        const id = await rq(t.objectStore('meta').add(meta));
        await rq(t.objectStore('orig').put(blob, id));
        await new Promise((res) => (t.oncomplete = res));
        return id;
      },
      async putMeta(meta) { const t = db.transaction('meta', 'readwrite'); await rq(t.objectStore('meta').put(meta)); },
      async all() { return rq(db.transaction('meta').objectStore('meta').getAll()); },
      async orig(id) { return rq(db.transaction('orig').objectStore('orig').get(id)); },
      async del(id) {
        const t = db.transaction(['meta', 'orig'], 'readwrite');
        t.objectStore('meta').delete(id); t.objectStore('orig').delete(id);
        await new Promise((res) => (t.oncomplete = res));
      },
    };
  })();

  /* ================= OpenCV loading ================= */
  let cv = null;
  function initCV() {
    return new Promise((resolve, reject) => {
      const t0 = Date.now();
      (function poll() {
        const c = window.cv;
        if (c) {
          if (c.Mat) return resolve(c);
          if (typeof c.then === 'function') { c.then((m) => { window.cv = m; resolve(m); }); return; }
          c.onRuntimeInitialized = () => resolve(c); return;
        }
        if (Date.now() - t0 > 180000) return reject(new Error('timeout'));
        setTimeout(poll, 120);
      })();
    });
  }

  /* ================= geometry / image jobs ================= */
  let chain = Promise.resolve();
  const enqueue = (fn) => { const p = chain.then(fn); chain = p.catch(() => { }); return p; };

  function downCanvas(src, sw, sh, maxSide) {
    const s = Math.min(1, maxSide / Math.max(sw, sh));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(sw * s)); c.height = Math.max(1, Math.round(sh * s));
    const x = c.getContext('2d', { willReadFrequently: true });
    x.imageSmoothingQuality = 'high';
    x.drawImage(src, 0, 0, c.width, c.height);
    return { c, x, s };
  }

  // Geometry-only flatten: perspective warp of the corners to a rectangle. No colour changes.
  function warpToCanvas(img, iw, ih, corners, rot, outCap, srcCap) {
    const { c: sc, x: sx, s } = downCanvas(img, iw, ih, srcCap);
    const q = corners.map((p) => [p[0] * s, p[1] * s]);
    let ow = Math.max(dist(q[0], q[1]), dist(q[3], q[2])), oh = Math.max(dist(q[0], q[3]), dist(q[1], q[2]));
    const f = Math.min(1, outCap / Math.max(ow, oh));
    ow = Math.max(8, Math.round(ow * f)); oh = Math.max(8, Math.round(oh * f));
    const srcM = cv.matFromImageData(sx.getImageData(0, 0, sc.width, sc.height));
    const A = cv.matFromArray(4, 1, cv.CV_32FC2, q.flat());
    const B = cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, ow, 0, ow, oh, 0, oh]);
    const M = cv.getPerspectiveTransform(A, B);
    const dst = new cv.Mat();
    cv.warpPerspective(srcM, dst, M, new cv.Size(ow, oh), cv.INTER_CUBIC, cv.BORDER_REPLICATE);
    let out = dst, extra = null;
    if (rot) {
      extra = new cv.Mat();
      cv.rotate(dst, extra, [0, cv.ROTATE_90_CLOCKWISE, cv.ROTATE_180, cv.ROTATE_90_COUNTERCLOCKWISE][rot]);
      out = extra;
    }
    const oc = document.createElement('canvas'); oc.width = out.cols; oc.height = out.rows;
    oc.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(out.data), out.cols, out.rows), 0, 0);
    [srcM, A, B, M, dst, extra].forEach((m) => m && m.delete());
    sc.width = 0;
    return oc;
  }

  function insetCorners(w, h) { const m = 0.04; return [[w * m, h * m], [w * (1 - m), h * m], [w * (1 - m), h * (1 - m)], [w * m, h * (1 - m)]]; }
  const clampPt = (p, w, h) => [Math.min(w, Math.max(0, p[0])), Math.min(h, Math.max(0, p[1]))];

  // Find + refine photo corners on a full-size image. liveQuad is optional (same framing as the image).
  function findCorners(src, fw, fh, live /* {quad,w,h} or null */) {
    const hi = downCanvas(src, fw, fh, 1280);
    const hm = cv.matFromImageData(hi.x.getImageData(0, 0, hi.c.width, hi.c.height));
    const det = D.detect(cv, hm, { minArea: 0.05, margin: 0.003 });
    hm.delete();
    const diag = Math.hypot(hi.c.width, hi.c.height);
    let quad = null, found = false;
    if (live) {
      const lq = live.quad.map((p) => [p[0] * hi.c.width / live.w, p[1] * hi.c.height / live.h]);
      if (det) {
        const d = lq.reduce((s, p, i) => s + dist(p, det.quad[i]), 0) / 4;
        if (d < 0.06 * diag) quad = det.quad;
      }
      quad = quad || lq; found = true;
    } else if (det) { quad = det.quad; found = true; }
    if (!found) return { corners: insetCorners(fw, fh), found: false };
    // sub-pixel edge refinement on a ≤2000px grayscale copy
    const rf = downCanvas(src, fw, fh, 2000);
    const id = rf.x.getImageData(0, 0, rf.c.width, rf.c.height).data;
    const gray = new Uint8Array(rf.c.width * rf.c.height);
    for (let i = 0, j = 0; j < gray.length; i += 4, j++) gray[j] = (id[i] * 77 + id[i + 1] * 150 + id[i + 2] * 29) >> 8;
    const k = rf.c.width / hi.c.width;
    const q2 = quad.map((p) => [p[0] * k, p[1] * k]);
    const ref = D.refine(gray, rf.c.width, rf.c.height, q2) || q2;
    hi.c.width = 0; rf.c.width = 0;
    return { corners: ref.map((p) => clampPt([p[0] / rf.s, p[1] / rf.s], fw, fh)), found: true };
  }

  // Shiny spots: clipped-white pixels away from the photo's border. Only a hint, never blocks a save.
  async function glareCheck(thumb) {
    try {
      const b = await createImageBitmap(thumb), c = document.createElement('canvas');
      c.width = b.width; c.height = b.height; const x = c.getContext('2d', { willReadFrequently: true });
      x.drawImage(b, 0, 0); b.close();
      const mx = Math.round(c.width * 0.1), my = Math.round(c.height * 0.1);
      const d = x.getImageData(mx, my, c.width - 2 * mx, c.height - 2 * my).data;
      let n = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i] >= 250 && d[i + 1] >= 250 && d[i + 2] >= 250) n++;
      c.width = 0;
      return n / (d.length / 4) > 0.004;
    } catch (e) { return false; }
  }

  async function makeThumb(meta, bmp) {
    const c = warpToCanvas(bmp, meta.w, meta.h, meta.corners, meta.rot || 0, 360, 1400);
    const b = await toBlob(c, 'image/jpeg', 0.82); c.width = 0; return b;
  }

  /* ================= state ================= */
  let scans = [];            // metadata list (ascending id)
  const thumbURL = new Map();
  let screen = 'start';

  function show(name, push) {
    if (screen === 'editor' && name !== 'editor') leaveEditor();
    document.querySelectorAll('.screen').forEach((e) => e.classList.remove('on'));
    $('#' + ({ start: 'start', cam: 'cam', gallery: 'gallery', editor: 'editor' }[name])).classList.add('on');
    screen = name;
    if (push) { try { history.pushState({ s: name }, ''); } catch (e) { } }
    if (name === 'gallery') renderGallery();
    if (name === 'cam') layoutVideo();
  }
  window.addEventListener('popstate', (e) => { const s = (e.state && e.state.s) || (cam.running ? 'cam' : 'start'); show(s === 'editor' ? 'gallery' : s, false); });

  function updateCamBadge() {
    $('#galCount').textContent = scans.length;
    const last = scans[scans.length - 1];
    const old = $('#galBtn img'); if (old) old.remove();
    if (last && last.thumb) { const im = new Image(); im.src = urlFor(last); $('#galBtn').prepend(im); $('#galEmpty').style.display = 'none'; }
    else $('#galEmpty').style.display = '';
  }
  function urlFor(m) {
    let u = thumbURL.get(m.id);
    if (!u || u.blob !== m.thumb) { if (u) URL.revokeObjectURL(u.url); u = { blob: m.thumb, url: URL.createObjectURL(m.thumb) }; thumbURL.set(m.id, u); }
    return u.url;
  }

  /* ================= camera + live scanning ================= */
  const cam = { running: false, stream: null, track: null, ic: null, mat: null, dw: 0, dh: 0, hist: [], lost: 0, armed: true, sig: null, sigC: null, shown: null, busy: false, last: 0, torch: false, wake: null };
  const video = $('#video'), ov = $('#ov'), octx = ov.getContext('2d');
  const dcanvas = document.createElement('canvas'), dctx = dcanvas.getContext('2d', { willReadFrequently: true });

  function setStatus(t, cls) { const s = $('#status'); s.textContent = t; s.className = cls || ''; }

  function layoutVideo() {
    const st = $('#stageCam'), w = st.clientWidth, h = st.clientHeight;
    const vw = video.videoWidth || 3, vh = video.videoHeight || 4;
    const k = Math.min(w / vw, h / vh), W = Math.floor(vw * k), H = Math.floor(vh * k);
    const wrap = $('#vwrap'); wrap.style.width = W + 'px'; wrap.style.height = H + 'px';
    ov.width = W; ov.height = H;
  }
  window.addEventListener('resize', () => { if (screen === 'cam') layoutVideo(); });

  async function startCamera() {
    const tries = [
      { video: { facingMode: { ideal: 'environment' }, width: { ideal: 3840 }, height: { ideal: 2160 }, frameRate: { ideal: 30 } }, audio: false },
      { video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false },
      { video: true, audio: false },
    ];
    let err;
    for (const c of tries) {
      try { cam.stream = await navigator.mediaDevices.getUserMedia(c); break; } catch (e) { err = e; }
    }
    if (!cam.stream) throw err;
    cam.track = cam.stream.getVideoTracks()[0];
    video.srcObject = cam.stream;
    await video.play();
    await new Promise((r) => { if (video.videoWidth) r(); else video.onloadedmetadata = r; });
    try {
      const caps = cam.track.getCapabilities ? cam.track.getCapabilities() : {};
      if (caps.focusMode && caps.focusMode.includes('continuous')) await cam.track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] });
      if (caps.torch) $('#torchBtn').style.display = '';
    } catch (e) { }
    try { if ('ImageCapture' in window) cam.ic = new ImageCapture(cam.track); } catch (e) { cam.ic = null; }
    try { cam.wake = await navigator.wakeLock.request('screen'); } catch (e) { }
    cam.running = true; layoutVideo();
    requestAnimationFrame(tick);
  }
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState === 'visible' && cam.running) { try { cam.wake = await navigator.wakeLock.request('screen'); } catch (e) { } }
  });

  // How long the photo must stay still before it is saved. Measured in time, not frames,
  // so slower phones (fewer frames per second) don't make you hold longer.
  const STEADY_MS = { fast: 350, normal: 550, careful: 900 };
  function maxDisp(h) {
    let m = 0;
    for (let c = 0; c < 4; c++) {
      let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
      h.forEach(({ q }) => { x0 = Math.min(x0, q[c][0]); x1 = Math.max(x1, q[c][0]); y0 = Math.min(y0, q[c][1]); y1 = Math.max(y1, q[c][1]); });
      m = Math.max(m, Math.hypot(x1 - x0, y1 - y0));
    }
    return m;
  }
  function signature(mat, q) {
    const A = cv.matFromArray(4, 1, cv.CV_32FC2, q.flat());
    const B = cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, 31, 0, 31, 31, 0, 31]);
    const M = cv.getPerspectiveTransform(A, B), o = new cv.Mat(), g = new cv.Mat();
    cv.warpPerspective(mat, o, M, new cv.Size(32, 32), cv.INTER_LINEAR);
    cv.cvtColor(o, g, cv.COLOR_RGBA2GRAY);
    const a = Float32Array.from(g.data); let m = 0; a.forEach((v) => (m += v)); m /= a.length;
    for (let i = 0; i < a.length; i++) a[i] -= m;
    [A, B, M, o, g].forEach((x) => x.delete());
    return a;
  }
  const sigDiff = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]); return s / a.length; };
  const centroid = (q) => [(q[0][0] + q[1][0] + q[2][0] + q[3][0]) / 4, (q[0][1] + q[1][1] + q[2][1] + q[3][1]) / 4];

  function tick(ts) {
    if (!cam.running) return;
    requestAnimationFrame(tick);
    if (ts - cam.last < 95 || cam.busy || screen !== 'cam' || !video.videoWidth) return;
    cam.last = ts;
    try { process(); } catch (e) { console.error(e); }
  }

  function process() {
    const vw = video.videoWidth, vh = video.videoHeight, s = Math.min(1, 640 / Math.max(vw, vh));
    const dw = Math.round(vw * s), dh = Math.round(vh * s);
    if (dcanvas.width !== dw || dcanvas.height !== dh) {
      dcanvas.width = dw; dcanvas.height = dh;
      if (cam.mat) cam.mat.delete(); cam.mat = new cv.Mat(dh, dw, cv.CV_8UC4); cam.dw = dw; cam.dh = dh; layoutVideo();
    }
    dctx.drawImage(video, 0, 0, dw, dh);
    cam.mat.data.set(dctx.getImageData(0, 0, dw, dh).data);
    const det = D.detect(cv, cam.mat, { minArea: 0.10, margin: 0.006 });
    const now = performance.now(), need = STEADY_MS[settings.steady] || 550;
    let steady = false, prog = 0;
    if (det) {
      cam.lost = 0; cam.hist.push({ q: det.quad, t: now });
      while (cam.hist.length > 3 && now - cam.hist[1].t >= need) cam.hist.shift();
      const disp = maxDisp(cam.hist), lim = 0.009 * Math.hypot(dw, dh);
      const span = now - cam.hist[0].t;
      prog = Math.min(1, span / need);
      steady = cam.hist.length >= 3 && span >= need && disp <= lim;
      if (disp > lim * 2.2) { cam.hist = [{ q: det.quad, t: now }]; prog = 0; }
      // smoothed display quad
      cam.shown = cam.shown ? cam.shown.map((p, i) => [p[0] * 0.5 + det.quad[i][0] * 0.5, p[1] * 0.5 + det.quad[i][1] * 0.5]) : det.quad;
    } else { cam.lost++; if (cam.lost >= 3) { cam.hist = []; cam.shown = null; } }

    if (!cam.armed) {
      if (cam.lost >= 4) { cam.armed = true; cam.hist = []; }
      else if (det && cam.sig && !samePhoto(det.quad)) { cam.armed = true; cam.hist = [{ q: det.quad, t: now }]; }
    }

    // overlay
    octx.clearRect(0, 0, ov.width, ov.height);
    if (cam.shown && det) {
      const k = ov.width / dw; if (!cam.armed) prog = 1;
      octx.beginPath(); cam.shown.forEach((p, i) => (i ? octx.lineTo(p[0] * k, p[1] * k) : octx.moveTo(p[0] * k, p[1] * k))); octx.closePath();
      const col = !cam.armed ? '52,211,153' : steady ? '52,211,153' : '251,191,36';
      octx.fillStyle = `rgba(${col},${!cam.armed ? 0.22 : 0.12 + 0.12 * prog})`; octx.fill();
      octx.lineWidth = 3; octx.strokeStyle = `rgb(${col})`; octx.stroke();
      cam.shown.forEach((p) => { octx.beginPath(); octx.arc(p[0] * k, p[1] * k, 6, 0, 7); octx.fillStyle = `rgb(${col})`; octx.fill(); });
    }
    // status
    if (!cam.armed) setStatus(det ? 'Saved ✓  Swap in the next photo' : 'Saved ✓', 'ok');
    else if (!det) setStatus('Put a photo in view on a plain background');
    else if (!settings.auto) setStatus('Photo found. Tap the shutter', 'hold');
    else if (!steady) setStatus('Hold still…', 'hold');
    else setStatus('Capturing…', 'ok');

    if (det && cam.armed && settings.auto && steady) {
      // A hand or glare can make the outline flicker for a moment, which re-arms the scanner.
      // Never auto-save the same photo, in the same place, twice in a row.
      if (cam.sig && samePhoto(det.quad)) { cam.armed = false; return; }
      capture(det.quad, false);
    }
  }
  // Is the photo at quad (in the current frame) the one we saved last?
  function samePhoto(q) {
    if (!cam.sig) return false;
    const d = sigDiff(signature(cam.mat, q), cam.sig), c0 = centroid(q), c1 = cam.sigC;
    return d <= 14 && Math.hypot(c0[0] - c1[0], c0[1] - c1[1]) <= 0.22 * cam.dw;
  }

  function flash() { const f = $('#flash'); f.style.transition = 'none'; f.style.opacity = '0.75'; requestAnimationFrame(() => { f.style.transition = 'opacity .3s'; f.style.opacity = '0'; }); }

  async function capture(liveQuad, manual) {
    if (cam.busy) return;
    cam.busy = true; cam.armed = false;
    try {
      const lq = liveQuad ? liveQuad.map((p) => p.slice()) : null, dw = cam.dw, dh = cam.dh;
      const sig = lq ? signature(cam.mat, lq) : null;
      cam.sig = sig; cam.sigC = lq ? centroid(lq) : [dw / 2, dh / 2];
      let src, fw, fh, blob, sameFraming = true;
      if (settings.quality === 'max' && cam.ic) {
        setStatus('Taking photo… hold still', 'hold');
        try {
          blob = await cam.ic.takePhoto(await photoSettings());
          const bm = await createImageBitmap(blob); src = bm; fw = bm.width; fh = bm.height; sameFraming = false;
        } catch (e) { console.warn('takePhoto failed, using video frame', e); blob = null; }
      }
      if (!blob) {
        const c = document.createElement('canvas'); c.width = video.videoWidth; c.height = video.videoHeight;
        c.getContext('2d').drawImage(video, 0, 0); src = c; fw = c.width; fh = c.height;
        flash(); beep(); // the frame is in hand: safe to swap now
        blob = await toBlob(c, 'image/jpeg', 0.95);
      } else { flash(); beep(); }
      const res = await enqueue(async () => findCorners(src, fw, fh, sameFraming && lq ? { quad: lq, w: dw, h: dh } : null));
      const meta = { created: Date.now(), uid: Date.now().toString(36) + Math.random().toString(36).slice(2, 10), w: fw, h: fh, corners: res.corners, rot: 0, auto: res.found, exported: false };
      meta.thumb = await enqueue(() => makeThumb(meta, src));
      meta.glare = await glareCheck(meta.thumb);
      meta.id = await DB.add(meta, blob);
      scans.push(meta); updateCamBadge(); Laptop.sync();
      if (src.close) src.close(); else src.width = 0;
      if (!res.found) toast('Couldn’t see the edges clearly. Check its corners in the gallery.', 3200);
      else if (meta.glare) toast('Looks like glare on that one. Tilt the photo or the light and rescan if needed.', 3200);
    } catch (e) {
      console.error(e); toast('Capture failed: ' + (e.message || e), 3000);
    } finally { cam.busy = false; if (manual) cam.armed = false; }
  }

  // Full-sensor stills: largest size the camera offers, and never fire the flash (glare on prints).
  let photoOpts = null;
  async function photoSettings() {
    if (photoOpts) return photoOpts;
    photoOpts = {};
    try {
      const pc = await cam.ic.getPhotoCapabilities();
      if (pc.imageWidth && pc.imageWidth.max) { photoOpts.imageWidth = pc.imageWidth.max; photoOpts.imageHeight = pc.imageHeight.max; }
      if (pc.fillLightMode && pc.fillLightMode.includes('off')) photoOpts.fillLightMode = 'off';
      if (pc.redEyeReduction === 'controllable') photoOpts.redEyeReduction = false;
    } catch (e) { }
    return photoOpts;
  }

  $('#shutter').onclick = () => {
    if (cam.busy) return;
    let q = null;
    if (cam.hist.length) q = cam.hist[cam.hist.length - 1].q;
    cam.hist = []; capture(q, true);
  };
  $('#autoBtn').onclick = () => { settings.auto = !settings.auto; saveSettings(); syncSettings(); };
  $('#torchBtn').onclick = async () => {
    try { cam.torch = !cam.torch; await cam.track.applyConstraints({ advanced: [{ torch: cam.torch }] }); $('#torchBtn').classList.toggle('on', cam.torch); } catch (e) { toast('Light not available'); }
  };

  /* ================= settings sheet ================= */
  function syncSettings() {
    $('#setAuto').checked = settings.auto; $('#setSteady').value = settings.steady; $('#setQual').value = settings.quality; $('#setSound').checked = settings.sound;
    const b = $('#autoBtn'); b.textContent = 'Auto: ' + (settings.auto ? 'ON' : 'OFF'); b.classList.toggle('on', settings.auto);
  }
  $('#setBtn').onclick = () => $('#setSheet').classList.add('on');
  $('#setClose').onclick = () => $('#setSheet').classList.remove('on');
  ['setAuto', 'setSteady', 'setQual', 'setSound'].forEach((id) => ($('#' + id).onchange = () => {
    settings.auto = $('#setAuto').checked; settings.steady = $('#setSteady').value; settings.quality = $('#setQual').value; settings.sound = $('#setSound').checked;
    saveSettings(); syncSettings();
  }));

  /* ================= gallery ================= */
  let selMode = false; const sel = new Set();
  function renderGallery() {
    const g = $('#grid'); g.innerHTML = '';
    const order = scans.slice().reverse();
    if (!order.length) { g.innerHTML = '<div id="empty">No scans yet.<br>Go back and hold a photo up to the camera.</div>'; }
    order.forEach((m) => {
      const d = document.createElement('div'); d.className = 'card' + (sel.has(m.id) ? ' sel' : ''); d.dataset.id = m.id;
      const im = new Image(); im.src = urlFor(m); d.appendChild(im);
      d.insertAdjacentHTML('beforeend', `<span class="num">#${scans.indexOf(m) + 1}</span>`);
      if (!m.auto) d.insertAdjacentHTML('beforeend', '<span class="tag warn">check</span>');
      else if (m.glare && !m.exported) d.insertAdjacentHTML('beforeend', '<span class="tag warn">glare?</span>');
      else if (m.exported) d.insertAdjacentHTML('beforeend', '<span class="tag done">saved</span>');
      else if (Laptop.on && m.rid && !m.dirty) d.insertAdjacentHTML('beforeend', '<span class="tag done">laptop</span>');
      d.onclick = () => { if (selMode) { sel.has(m.id) ? sel.delete(m.id) : sel.add(m.id); renderGallery(); } else openEditor(m.id); };
      g.appendChild(d);
    });
    const n = scans.length, ex = scans.filter((m) => m.exported).length;
    $('#galTitle').textContent = selMode ? sel.size + ' selected' : n + ' scan' + (n === 1 ? '' : 's');
    $('#selBtn').textContent = selMode ? 'Cancel' : 'Select';
    $('#selAllBtn').style.display = $('#delSelBtn').style.display = selMode ? '' : 'none';
    $('#expBtn').style.display = selMode ? 'none' : '';
    $('#expBtn').disabled = !n;
    let info = `${ex} of ${n} exported`;
    if (navigator.storage && navigator.storage.estimate) navigator.storage.estimate().then((e) => { $('#galInfo').textContent = `${info} · using ${(e.usage / 1048576).toFixed(0)} MB on this phone`; });
    $('#galInfo').textContent = info;
  }
  $('#galBtn').onclick = () => show('gallery', true);
  $('#openGal0').onclick = () => show('gallery', true);
  $('#galBack').onclick = () => { if (history.state && history.state.s === 'gallery') history.back(); else show(cam.running ? 'cam' : 'start', true); };
  $('#selBtn').onclick = () => { selMode = !selMode; sel.clear(); renderGallery(); };
  $('#selAllBtn').onclick = () => { scans.forEach((m) => sel.add(m.id)); renderGallery(); };
  $('#delSelBtn').onclick = async () => {
    if (!sel.size || !confirm(`Delete ${sel.size} scan(s) from this phone? This can’t be undone.`)) return;
    for (const id of sel) { Laptop.remove(scans.find((m) => m.id === id)); await DB.del(id); const u = thumbURL.get(id); if (u) { URL.revokeObjectURL(u.url); thumbURL.delete(id); } }
    scans = scans.filter((m) => !sel.has(m.id)); sel.clear(); selMode = false; updateCamBadge(); renderGallery();
  };

  /* ================= corner editor ================= */
  const svg = $('#svg'), poly = $('#poly'), hs = $('#hs'), edImg = $('#edImg'), loupe = $('#loupe'), lctx = loupe.getContext('2d');
  const ed = { m: null, bmp: null, url: null, corners: null, orig: null, dirty: false, zoom: 1, cx: 0, cy: 0, active: -1, off: [0, 0], ptrs: new Map(), pinch: null, pan: null };

  async function openEditor(id) {
    const m = scans.find((x) => x.id === id); if (!m) return;
    if (ed.m && ed.m !== m && ed.dirty) await commitEditor();
    ed.m = m; ed.dirty = false;
    ed.corners = m.corners.map((p) => p.slice()); ed.orig = m.corners.map((p) => p.slice());
    const blob = await DB.orig(id);
    if (ed.url) URL.revokeObjectURL(ed.url);
    ed.url = URL.createObjectURL(blob);
    if (ed.bmp && ed.bmp.close) ed.bmp.close();
    ed.bmp = await createImageBitmap(blob);
    edImg.setAttribute('href', ed.url); edImg.setAttribute('width', m.w); edImg.setAttribute('height', m.h);
    ed.zoom = 1; ed.cx = m.w / 2; ed.cy = m.h / 2;
    buildHandles(); applyView(); draw();
    $('#edTitle').textContent = `Scan #${scans.indexOf(m) + 1} of ${scans.length} · ${m.w}×${m.h}`;
    if (screen !== 'editor') show('editor', true);
  }
  function applyView() {
    const m = ed.m, w = m.w / ed.zoom, h = m.h / ed.zoom;
    ed.cx = Math.min(m.w - w / 2, Math.max(w / 2, ed.cx)); ed.cy = Math.min(m.h - h / 2, Math.max(h / 2, ed.cy));
    svg.setAttribute('viewBox', `${ed.cx - w / 2} ${ed.cy - h / 2} ${w} ${h}`);
    const sc = svg.getScreenCTM(); const px = sc ? 1 / sc.a : w / svg.clientWidth || 1;
    hs.querySelectorAll('.hv').forEach((c) => c.setAttribute('r', 9 * px));
    hs.querySelectorAll('.hh').forEach((c) => c.setAttribute('r', 30 * px));
  }
  function buildHandles() {
    hs.innerHTML = '';
    for (let i = 0; i < 4; i++) {
      const v = document.createElementNS('http://www.w3.org/2000/svg', 'circle'); v.setAttribute('class', 'hv'); v.dataset.i = i;
      const h = document.createElementNS('http://www.w3.org/2000/svg', 'circle'); h.setAttribute('class', 'hh'); h.dataset.i = i;
      hs.appendChild(v); hs.appendChild(h);
    }
  }
  function draw() {
    const c = ed.corners;
    poly.setAttribute('points', c.map((p) => p.join(',')).join(' '));
    hs.querySelectorAll('circle').forEach((e) => { const p = c[+e.dataset.i]; e.setAttribute('cx', p[0]); e.setAttribute('cy', p[1]); });
    applyView();
  }
  function toImg(ev) {
    const pt = svg.createSVGPoint(); pt.x = ev.clientX; pt.y = ev.clientY;
    const p = pt.matrixTransform(svg.getScreenCTM().inverse()); return [p.x, p.y];
  }
  function drawLoupe(i) {
    const p = ed.corners[i], R = 22; // image px radius shown
    const W = loupe.width; lctx.clearRect(0, 0, W, W);
    lctx.save(); lctx.beginPath(); lctx.arc(W / 2, W / 2, W / 2, 0, 7); lctx.clip();
    lctx.fillStyle = '#000'; lctx.fillRect(0, 0, W, W);
    const k = W / (2 * R);
    lctx.imageSmoothingEnabled = false;
    lctx.drawImage(ed.bmp, p[0] - R, p[1] - R, 2 * R, 2 * R, 0, 0, W, W);
    lctx.strokeStyle = '#34d399'; lctx.lineWidth = 2; lctx.beginPath();
    [-1, 1].forEach((d) => {
      const n = ed.corners[(i + (d === 1 ? 1 : 3)) % 4], dx = n[0] - p[0], dy = n[1] - p[1], L = Math.hypot(dx, dy) || 1;
      lctx.moveTo(W / 2, W / 2); lctx.lineTo(W / 2 + (dx / L) * W, W / 2 + (dy / L) * W);
    });
    lctx.stroke();
    lctx.strokeStyle = '#fff'; lctx.lineWidth = 1; lctx.beginPath();
    lctx.moveTo(W / 2 - 10, W / 2); lctx.lineTo(W / 2 + 10, W / 2); lctx.moveTo(W / 2, W / 2 - 10); lctx.lineTo(W / 2, W / 2 + 10); lctx.stroke();
    lctx.restore();
    const left = p[0] > ed.m.w / 2; // keep the loupe on the opposite side of the screen
    loupe.style.left = left ? '8px' : 'auto'; loupe.style.right = left ? 'auto' : '8px';
    loupe.style.display = 'block';
  }

  svg.addEventListener('pointerdown', (ev) => {
    svg.setPointerCapture(ev.pointerId);
    ed.ptrs.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    const t = ev.target;
    if (ed.ptrs.size === 1 && t.classList && t.classList.contains('hh')) {
      const i = +t.dataset.i, p = toImg(ev);
      ed.active = i; ed.off = [ed.corners[i][0] - p[0], ed.corners[i][1] - p[1]]; drawLoupe(i);
    } else if (ed.ptrs.size === 2) {
      ed.active = -1; loupe.style.display = 'none';
      const [a, b] = [...ed.ptrs.values()];
      ed.pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), z: ed.zoom, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
    } else if (ed.ptrs.size === 1) { ed.pan = { x: ev.clientX, y: ev.clientY }; }
  });
  svg.addEventListener('pointermove', (ev) => {
    if (!ed.ptrs.has(ev.pointerId)) return;
    ed.ptrs.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (ed.active >= 0) {
      const p = toImg(ev), m = ed.m;
      ed.corners[ed.active] = [Math.min(m.w, Math.max(0, p[0] + ed.off[0])), Math.min(m.h, Math.max(0, p[1] + ed.off[1]))];
      ed.dirty = true; draw(); drawLoupe(ed.active);
    } else if (ed.ptrs.size === 2 && ed.pinch) {
      const [a, b] = [...ed.ptrs.values()], d = Math.hypot(a.x - b.x, a.y - b.y), mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      const unit = 1 / svg.getScreenCTM().a;
      ed.cx -= (mx - ed.pinch.mx) * unit; ed.cy -= (my - ed.pinch.my) * unit;
      ed.zoom = Math.min(14, Math.max(1, ed.pinch.z * d / ed.pinch.d));
      ed.pinch.mx = mx; ed.pinch.my = my; applyView();
    } else if (ed.pan && ed.ptrs.size === 1 && ed.zoom > 1) {
      const unit = 1 / svg.getScreenCTM().a;
      ed.cx -= (ev.clientX - ed.pan.x) * unit; ed.cy -= (ev.clientY - ed.pan.y) * unit; ed.pan = { x: ev.clientX, y: ev.clientY }; applyView();
    }
  });
  const endPtr = (ev) => {
    ed.ptrs.delete(ev.pointerId);
    if (ed.active >= 0) { ed.active = -1; loupe.style.display = 'none'; persistCorners(); }
    if (ed.ptrs.size < 2) ed.pinch = null;
    if (!ed.ptrs.size) ed.pan = null;
  };
  svg.addEventListener('pointerup', endPtr); svg.addEventListener('pointercancel', endPtr);
  svg.addEventListener('wheel', (ev) => { ev.preventDefault(); const p = toImg(ev); ed.zoom = Math.min(14, Math.max(1, ed.zoom * (ev.deltaY < 0 ? 1.2 : 1 / 1.2))); ed.cx += (p[0] - ed.cx) * 0.15; ed.cy += (p[1] - ed.cy) * 0.15; applyView(); }, { passive: false });
  window.addEventListener('resize', () => { if (screen === 'editor') applyView(); });

  async function persistCorners() { // saved immediately, thumbnail refreshed when you leave / move on
    const m = ed.m; if (!m) return;
    m.corners = ed.corners.map((p) => p.slice()); m.exported = false; m.auto = true; ed.thumbStale = true;
    if (m.rid) m.dirty = true;
    const copy = Object.assign({}, m); await DB.putMeta(copy); Laptop.sync();
  }
  async function commitEditor() {
    const m = ed.m; if (!m) return;
    if (ed.thumbStale) {
      ed.thumbStale = false;
      try { m.thumb = await enqueue(() => makeThumb(m, ed.bmp)); await DB.putMeta(Object.assign({}, m)); } catch (e) { console.error(e); }
    }
    ed.dirty = false;
  }
  function leaveEditor() { const p = commitEditor(); p.then(() => { updateCamBadge(); if (screen === 'gallery') renderGallery(); }); }

  async function step(d) {
    if (!ed.m) return; const i = scans.indexOf(ed.m) + d;
    if (i < 0 || i >= scans.length) return;
    await commitEditor(); await openEditor(scans[i].id);
  }
  $('#edPrev').onclick = () => step(-1); $('#edNext').onclick = () => step(1);
  $('#edBack').onclick = () => { if (history.state && history.state.s === 'editor') history.back(); else show('gallery', true); };
  $('#edReset').onclick = () => { ed.corners = ed.orig.map((p) => p.slice()); draw(); ed.dirty = true; persistCorners(); };
  $('#edRot').onclick = async () => { ed.m.rot = ((ed.m.rot || 0) + 1) % 4; ed.m.exported = false; ed.thumbStale = true; if (ed.m.rid) ed.m.dirty = true; await DB.putMeta(Object.assign({}, ed.m)); Laptop.sync(); toast('Output rotated ' + ed.m.rot * 90 + '°'); };
  $('#edAuto').onclick = async () => {
    const r = await enqueue(() => findCorners(ed.bmp, ed.m.w, ed.m.h, null));
    if (!r.found) return toast('Couldn’t find the edges. Drag the dots by hand.');
    ed.corners = r.corners; draw(); ed.dirty = true; persistCorners(); toast('Corners re-fitted');
  };
  $('#edPv').onclick = async () => {
    const c = await enqueue(() => warpToCanvas(ed.bmp, ed.m.w, ed.m.h, ed.corners, ed.m.rot || 0, 1600, 3000));
    const pc = $('#pvc'); pc.width = c.width; pc.height = c.height; pc.getContext('2d').drawImage(c, 0, 0); c.width = 0; $('#pv').classList.add('on');
  };
  $('#pv').onclick = () => $('#pv').classList.remove('on');
  $('#edDel').onclick = async () => {
    if (!confirm('Delete this scan?')) return;
    const m = ed.m, i = scans.indexOf(m); await DB.del(m.id); Laptop.remove(m);
    const u = thumbURL.get(m.id); if (u) { URL.revokeObjectURL(u.url); thumbURL.delete(m.id); }
    scans.splice(i, 1); ed.m = null; ed.thumbStale = false; updateCamBadge();
    if (scans.length) await openEditor(scans[Math.min(i, scans.length - 1)].id); else show('gallery', true);
  };

  /* ================= export ================= */
  const crcT = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  const crc32 = (u8) => { let c = 0xffffffff; for (let i = 0; i < u8.length; i++) c = crcT[(c ^ u8[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  async function makeZip(files) { // store-only ZIP (JPEGs don't compress)
    const parts = [], cen = []; let off = 0; const enc = new TextEncoder();
    for (const f of files) {
      const data = new Uint8Array(await f.blob.arrayBuffer()), name = enc.encode(f.name), crc = crc32(data);
      const h = new DataView(new ArrayBuffer(30));
      h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, 0, true);
      h.setUint16(10, 0, true); h.setUint16(12, 0x21, true); h.setUint32(14, crc, true); h.setUint32(18, data.length, true); h.setUint32(22, data.length, true);
      h.setUint16(26, name.length, true); h.setUint16(28, 0, true);
      parts.push(h.buffer, name, f.blob);
      const c = new DataView(new ArrayBuffer(46));
      c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true); c.setUint16(10, 0, true);
      c.setUint16(12, 0, true); c.setUint16(14, 0x21, true); c.setUint32(16, crc, true); c.setUint32(20, data.length, true); c.setUint32(24, data.length, true);
      c.setUint16(28, name.length, true); c.setUint32(42, off, true);
      cen.push(c.buffer, name);
      off += 30 + name.length + data.length;
    }
    const cenSize = cen.reduce((s, b) => s + (b.byteLength || b.length), 0);
    const e = new DataView(new ArrayBuffer(22));
    e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true); e.setUint32(12, cenSize, true); e.setUint32(16, off, true);
    return new Blob([...parts, ...cen, e.buffer], { type: 'application/zip' });
  }

  const ex = { batch: [], files: [], frames: [] };
  function expRefresh() {
    const pending = scans.filter((m) => !m.exported).length;
    $('#expInfo').textContent = pending ? `${pending} scan${pending === 1 ? '' : 's'} not exported yet. Photos are cropped and flattened at full resolution, with no filters.` : 'Everything is exported. 🎉';
    $('#expRender').style.display = pending ? '' : 'none'; $('#expShare').style.display = $('#expZip').style.display = 'none';
    $('#expProg').style.width = '0'; $('#expMsg').textContent = '';
  }
  $('#expBtn').onclick = () => { expRefresh(); $('#expFrames').checked = !!settings.frames; $('#expSheet').classList.add('on'); };
  $('#expFrames').onchange = () => { settings.frames = $('#expFrames').checked; saveSettings(); };
  $('#expClose').onclick = () => { $('#expSheet').classList.remove('on'); renderGallery(); };
  $('#expRender').onclick = async () => {
    const n = +$('#expBatch').value, batch = scans.filter((m) => !m.exported).slice(0, n);
    $('#expRender').disabled = true; ex.batch = batch; ex.files = []; ex.frames = [];
    try {
      for (let i = 0; i < batch.length; i++) {
        const m = batch[i]; $('#expMsg').textContent = `Rendering ${i + 1} of ${batch.length}…`; $('#expProg').style.width = (100 * i / batch.length) + '%';
        await sleep(15);
        const blob = await DB.orig(m.id), bmp = await createImageBitmap(blob);
        const c = await enqueue(() => warpToCanvas(bmp, m.w, m.h, m.corners, m.rot || 0, 6000, 6500));
        const jb = await toBlob(c, 'image/jpeg', 0.95); c.width = 0; bmp.close();
        ex.files.push({ name: `album_${pad(m.id)}.jpg`, blob: jb });
        ex.frames.push({ name: `album_${pad(m.id)}.jpg`, original: `originals/album_${pad(m.id)}.jpg`, blob,
          frame: [m.w, m.h], corners: m.corners, rot: m.rot || 0, auto: !!m.auto, created: m.created });
      }
      $('#expProg').style.width = '100%'; $('#expMsg').textContent = `${ex.files.length} photos ready.`;
      $('#expZip').style.display = '';
      const test = ex.files.map((f) => new File([f.blob], f.name, { type: 'image/jpeg' }));
      if (navigator.canShare && navigator.canShare({ files: test })) $('#expShare').style.display = '';
      $('#expRender').style.display = 'none';
    } catch (e) { console.error(e); $('#expMsg').textContent = 'Failed: ' + (e.message || e); }
    $('#expRender').disabled = false;
  };
  async function markExported() {
    for (const m of ex.batch) { m.exported = true; await DB.putMeta(Object.assign({}, m)); }
    ex.batch = []; ex.files = []; ex.frames = []; expRefresh();
    $('#expMsg').textContent = 'Batch exported. Tap “Prepare next batch” for more.';
  }
  $('#expShare').onclick = async () => {
    try {
      const files = ex.files.map((f) => new File([f.blob], f.name, { type: 'image/jpeg' }));
      await navigator.share({ files, title: 'Album scans' });
      await markExported();
    } catch (e) { if (e.name !== 'AbortError') toast('Share failed. Try the ZIP instead.', 3000); }
  };
  $('#expZip').onclick = async () => {
    $('#expMsg').textContent = 'Zipping…';
    const first = ex.files[0].name.replace('album_', '').replace('.jpg', ''), last = ex.files[ex.files.length - 1].name.replace('album_', '').replace('.jpg', '');
    let files = ex.files, suffix = '';
    if ($('#expFrames').checked && ex.frames.length) {
      // the raw camera shots plus the corners used for each crop, all in the shot's own pixel coordinates
      const info = { app: 'album-scanner', version: 1, coords: 'pixels of the original, EXIF orientation applied',
        scans: ex.frames.map(({ blob, ...f }) => f) };
      files = files.concat(ex.frames.map((f) => ({ name: f.original, blob: f.blob })),
        [{ name: 'scans.json', blob: new Blob([JSON.stringify(info, null, 1)], { type: 'application/json' }) }]);
      suffix = '_with_frames';
    }
    const z = await makeZip(files), a = document.createElement('a');
    a.href = URL.createObjectURL(z); a.download = `album_scans_${first}-${last}${suffix}.zip`; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    if (confirm('Did the ZIP download finish? Tap OK to mark this batch as exported.')) await markExported();
  };

  /* ================= laptop companion =================
     When this page is opened from the laptop server (https://<laptop-ip>:8443), every scan is also
     sent there: the original capture plus its corners. The phone keeps its own copy too, so nothing
     is lost if the Wi-Fi drops; unsent scans are retried. On GitHub Pages this stays switched off. */
  const Laptop = {
    on: false, busy: false, again: false, retryT: 0,
    async hello() {
      try {
        const r = await fetch('api/hello', { cache: 'no-store' });
        if (r.ok && (await r.json()).app === 'album-scanner-laptop') { this.on = true; this.badge(); this.sync(); }
      } catch (e) { }
    },
    badge() {
      const b = $('#lapBadge'); if (!this.on) return;
      const wait = scans.filter((m) => !m.rid || m.dirty).length;
      b.style.display = ''; b.textContent = wait ? `Laptop: ${wait} to send` : 'Laptop ✓';
      b.className = wait ? 'hold' : 'ok';
    },
    async sync() {
      if (!this.on) return;
      if (this.busy) { this.again = true; return; }
      this.busy = true; clearTimeout(this.retryT);
      try {
        // pull corner fixes made on the laptop
        const r = await fetch('api/scans', { cache: 'no-store' });
        if (r.ok) {
          const remote = new Map((await r.json()).map((x) => [x.id, x]));
          for (const m of scans) {
            const x = m.rid && remote.get(m.rid);
            if (x && !m.dirty && x.v > (m.rv || 0)) {
              m.corners = x.corners; m.rot = x.rot; m.rv = x.v; m.auto = x.auto;
              try { const bmp = await createImageBitmap(await DB.orig(m.id)); m.thumb = await enqueue(() => makeThumb(m, bmp)); bmp.close(); } catch (e) { }
              await DB.putMeta(Object.assign({}, m));
              if (ed.m === m) { ed.corners = m.corners.map((p) => p.slice()); draw(); }
            }
          }
        }
        // push new scans, then edits
        for (const m of scans.slice()) {
          if (!scans.includes(m)) continue;
          if (!m.rid) {
            if (!m.uid) m.uid = 'old' + m.id + '-' + m.created;
            const meta = { uid: m.uid, created: m.created, w: m.w, h: m.h, corners: m.corners, rot: m.rot || 0, auto: m.auto, glare: !!m.glare };
            const up = await fetch('api/scans', { method: 'POST', headers: { 'x-meta': encodeURIComponent(JSON.stringify(meta)), 'content-type': 'image/jpeg' }, body: await DB.orig(m.id) });
            if (!up.ok) throw new Error('upload ' + up.status);
            const x = await up.json(); m.rid = x.id; m.rv = x.v; m.dirty = false;
            if (x.v === 1 && (JSON.stringify(x.corners) !== JSON.stringify(m.corners) || x.rot !== (m.rot || 0))) m.dirty = true;
            await DB.putMeta(Object.assign({}, m));
          }
          if (m.dirty) {
            const put = await fetch('api/scans/' + m.rid, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ corners: m.corners, rot: m.rot || 0 }) });
            if (put.status === 404) { m.rid = null; m.dirty = false; await DB.putMeta(Object.assign({}, m)); this.again = true; continue; } // deleted on the laptop: send again
            if (!put.ok) throw new Error('update ' + put.status);
            const x = await put.json(); m.rv = x.v; m.dirty = false;
            await DB.putMeta(Object.assign({}, m));
          }
          this.badge();
        }
      } catch (e) {
        console.warn('laptop sync', e); this.retryT = setTimeout(() => this.sync(), 5000);
        const b = $('#lapBadge'); b.textContent = 'Laptop: not reachable'; b.className = 'bad';
      }
      this.busy = false; this.badge();
      if (screen === 'gallery') renderGallery();
      if (this.again) { this.again = false; this.sync(); }
    },
    remove(m) { if (this.on && m && m.rid) fetch('api/scans/' + m.rid, { method: 'DELETE' }).catch(() => { }); },
  };

  /* ================= boot ================= */
  $('#startBtn').onclick = async () => {
    $('#startBtn').disabled = true; $('#cvState').textContent = 'Opening camera…';
    try { await startCamera(); show('cam', true); updateCamBadge(); }
    catch (e) {
      console.error(e); $('#startBtn').disabled = false;
      $('#cvState').textContent = 'Camera unavailable: ' + (e.name === 'NotAllowedError' ? 'permission was denied. Allow camera access for this site and try again.' : (e.message || e));
    }
  };

  (async function boot() {
    syncSettings();
    try { await DB.open(); scans = (await DB.all()).sort((a, b) => a.id - b.id); } catch (e) { $('#cvState').textContent = 'Storage unavailable: ' + e.message; }
    try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) { }
    if (scans.length) { $('#openGal0').style.display = ''; $('#openGal0').textContent = `Open saved scans (${scans.length})`; }
    if (!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia)) { $('#cvState').textContent = 'This page needs HTTPS to use the camera.'; }
    try {
      cv = await initCV(); window.__cv = cv;
      $('#startBtn').disabled = false; $('#startBtn').textContent = 'Start scanning';
    } catch (e) { $('#startBtn').textContent = 'Engine failed to load'; $('#cvState').textContent = 'Reload the page. ' + e.message; }
    try { history.replaceState({ s: 'start' }, ''); } catch (e) { }
    if ('serviceWorker' in navigator) { try { navigator.serviceWorker.register('sw.js').catch(() => { }); } catch (e) { } }
    Laptop.hello();
  })();

  window.__app = { get scans() { return scans; }, cam, settings };
})();
