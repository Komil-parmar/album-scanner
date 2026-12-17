/* Album Scanner — laptop desk page.
   Shows every scan the phone sent, lets you fix corners with a mouse on a big screen, and renders
   the straightened full-resolution JPEGs into the scans folder (geometry only, no filters). */
(function () {
  'use strict';
  const $ = (s) => document.querySelector(s);
  const D = window.Detector, dist = D.dist;
  const API = '/api/scans';
  let cv = null, scans = [], hello = null;

  /* ---------- helpers ---------- */
  let toastT;
  function toast(m, ms) { const t = $('#toast'); t.textContent = m; t.style.display = 'block'; clearTimeout(toastT); toastT = setTimeout(() => (t.style.display = 'none'), ms || 2200); }
  const toBlob = (c, q) => new Promise((r) => c.toBlob(r, 'image/jpeg', q));
  const fileName = (s) => s.file;
  function initCV() {
    return new Promise((resolve) => {
      (function poll() {
        const c = window.cv;
        if (c) { if (c.Mat) return resolve(c); if (typeof c.then === 'function') return c.then((m) => resolve(m)); c.onRuntimeInitialized = () => resolve(c); return; }
        setTimeout(poll, 120);
      })();
    });
  }
  function downCanvas(src, sw, sh, maxSide) {
    const s = Math.min(1, maxSide / Math.max(sw, sh)), c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(sw * s)); c.height = Math.max(1, Math.round(sh * s));
    const x = c.getContext('2d', { willReadFrequently: true }); x.imageSmoothingQuality = 'high'; x.drawImage(src, 0, 0, c.width, c.height);
    return { c, x, s };
  }
  // Same geometry-only flatten as the phone: perspective warp + optional quarter turns. No colour changes.
  function warp(img, iw, ih, corners, rot, outCap, srcCap) {
    const { c: sc, x: sx, s } = downCanvas(img, iw, ih, srcCap);
    const q = corners.map((p) => [p[0] * s, p[1] * s]);
    let ow = Math.max(dist(q[0], q[1]), dist(q[3], q[2])), oh = Math.max(dist(q[0], q[3]), dist(q[1], q[2]));
    const f = Math.min(1, outCap / Math.max(ow, oh));
    ow = Math.max(8, Math.round(ow * f)); oh = Math.max(8, Math.round(oh * f));
    const srcM = cv.matFromImageData(sx.getImageData(0, 0, sc.width, sc.height));
    const A = cv.matFromArray(4, 1, cv.CV_32FC2, q.flat()), B = cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, ow, 0, ow, oh, 0, oh]);
    const M = cv.getPerspectiveTransform(A, B), dst = new cv.Mat();
    cv.warpPerspective(srcM, dst, M, new cv.Size(ow, oh), cv.INTER_CUBIC, cv.BORDER_REPLICATE);
    let out = dst, extra = null;
    if (rot) { extra = new cv.Mat(); cv.rotate(dst, extra, [0, cv.ROTATE_90_CLOCKWISE, cv.ROTATE_180, cv.ROTATE_90_COUNTERCLOCKWISE][rot]); out = extra; }
    const oc = document.createElement('canvas'); oc.width = out.cols; oc.height = out.rows;
    oc.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(out.data), out.cols, out.rows), 0, 0);
    [srcM, A, B, M, dst, extra].forEach((m) => m && m.delete()); sc.width = 0;
    return oc;
  }
  // Same corner finder the phone uses after a capture (detect, then sub-pixel edge refinement).
  function findCorners(src, fw, fh) {
    const hi = downCanvas(src, fw, fh, 1280);
    const hm = cv.matFromImageData(hi.x.getImageData(0, 0, hi.c.width, hi.c.height));
    const det = D.detect(cv, hm, { minArea: 0.05, margin: 0.003 }); hm.delete();
    if (!det) return null;
    const rf = downCanvas(src, fw, fh, 2000), id = rf.x.getImageData(0, 0, rf.c.width, rf.c.height).data;
    const gray = new Uint8Array(rf.c.width * rf.c.height);
    for (let i = 0, j = 0; j < gray.length; i += 4, j++) gray[j] = (id[i] * 77 + id[i + 1] * 150 + id[i + 2] * 29) >> 8;
    const k = rf.c.width / hi.c.width, q2 = det.quad.map((p) => [p[0] * k, p[1] * k]);
    const ref = D.refine(gray, rf.c.width, rf.c.height, q2) || q2;
    return ref.map((p) => [Math.min(fw, Math.max(0, p[0] / rf.s)), Math.min(fh, Math.max(0, p[1] / rf.s))]);
  }
  async function loadOriginal(s) {
    const r = await fetch(`${API}/${s.id}/original`); if (!r.ok) throw new Error('original missing');
    return createImageBitmap(await r.blob());
  }

  /* ---------- list + grid ---------- */
  async function refresh() {
    try {
      const r = await fetch(API, { cache: 'no-store' }); if (!r.ok) throw new Error(r.status);
      const list = await r.json();
      const changed = JSON.stringify(list) !== JSON.stringify(scans);
      scans = list;
      if (changed) renderGrid();
      $('#folder').textContent = hello ? 'Saving to ' + hello.folder : '';
      kickRenderer();
    } catch (e) { $('#folder').textContent = 'Can’t reach the laptop server. Is it still running?'; }
  }
  function renderGrid() {
    const g = $('#grid'); g.innerHTML = '';
    if (!scans.length) {
      g.innerHTML = '<div id="empty"><b>No scans yet.</b><br>Open the address shown in the server window on your phone,<br>tap Start scanning, and hold photos up to the camera. They appear here as they are taken.</div>';
      return;
    }
    scans.slice().reverse().forEach((s, i) => {
      const d = document.createElement('div'); d.className = 'card'; d.title = fileName(s);
      if (s.cv === s.v) { const im = new Image(); im.loading = 'lazy'; im.src = `${API}/${s.id}/cropped?cv=${s.cv}`; d.appendChild(im); }
      else d.insertAdjacentHTML('beforeend', '<span class="pend">saving…</span>');
      d.insertAdjacentHTML('beforeend', `<span class="num">#${s.id}</span>`);
      if (!s.auto) d.insertAdjacentHTML('beforeend', '<span class="tag">check</span>');
      else if (s.glare) d.insertAdjacentHTML('beforeend', '<span class="tag">glare?</span>');
      d.onclick = () => openEditor(s.id);
      g.appendChild(d);
    });
  }

  /* ---------- renderer: writes the cropped full-resolution JPEG for every scan that needs one ---------- */
  let rendering = false;
  async function kickRenderer() {
    if (rendering || !cv) return;
    rendering = true;
    try {
      for (;;) {
        const todo = scans.filter((s) => s.cv !== s.v);
        $('#state').textContent = todo.length ? `Saving ${todo.length} photo${todo.length > 1 ? 's' : ''}…` : `${scans.length} scan${scans.length === 1 ? '' : 's'} · all saved`;
        $('#state').className = todo.length ? 'busy' : '';
        if (!todo.length) break;
        const s = todo[0], v = s.v;
        const bmp = await loadOriginal(s);
        const c = warp(bmp, s.w, s.h, s.corners, s.rot || 0, 8192, 8192); bmp.close();
        const blob = await toBlob(c, 0.95); c.width = 0;
        const r = await fetch(`${API}/${s.id}/cropped?v=${v}`, { method: 'POST', body: blob });
        if (r.ok) Object.assign(s, await r.json());
        else if (r.status === 409) { await refresh0(); }
        else { console.error('save failed', r.status); break; }
        renderGrid();
      }
    } catch (e) { console.error(e); $('#state').textContent = 'Saving failed: ' + e.message; }
    rendering = false;
  }
  async function refresh0() { const r = await fetch(API, { cache: 'no-store' }); if (r.ok) scans = await r.json(); }

  /* ---------- editor ---------- */
  const svg = $('#svg'), poly = $('#poly'), hs = $('#hs'), img = $('#edImg'), loupe = $('#loupe'), lctx = loupe.getContext('2d');
  const ed = { s: null, bmp: null, url: null, c: null, undo: [], sel: 0, drag: -1, off: [0, 0], pan: null, zoom: 1, cx: 0, cy: 0 };

  async function openEditor(id) {
    const s = scans.find((x) => x.id === id); if (!s) return;
    await flushSave();
    ed.s = s; ed.c = s.corners.map((p) => p.slice()); ed.undo = []; ed.sel = 0;
    $('#ed').classList.add('on');
    $('#edTitle').textContent = `${fileName(s)}  ·  ${s.w}×${s.h}  ·  ${scans.indexOf(s) + 1} of ${scans.length}`;
    if (ed.bmp) ed.bmp.close(); if (ed.url) URL.revokeObjectURL(ed.url);
    const blob = await (await fetch(`${API}/${s.id}/original`)).blob();
    if (ed.s !== s) return;
    ed.url = URL.createObjectURL(blob); ed.bmp = await createImageBitmap(blob);
    img.setAttribute('href', ed.url); img.setAttribute('width', s.w); img.setAttribute('height', s.h);
    ed.zoom = 1; ed.cx = s.w / 2; ed.cy = s.h / 2;
    buildHandles(); draw(); preview();
  }
  function closeEditor() { flushSave(); $('#ed').classList.remove('on'); loupe.style.display = 'none'; ed.s = null; }
  function buildHandles() {
    hs.innerHTML = '';
    for (let i = 0; i < 4; i++) for (const cls of ['hv', 'hh']) {
      const e = document.createElementNS('http://www.w3.org/2000/svg', 'circle'); e.setAttribute('class', cls); e.dataset.i = i; hs.appendChild(e);
    }
  }
  function view() {
    const s = ed.s, w = s.w / ed.zoom, h = s.h / ed.zoom;
    ed.cx = Math.min(s.w - w / 2, Math.max(w / 2, ed.cx)); ed.cy = Math.min(s.h - h / 2, Math.max(h / 2, ed.cy));
    svg.setAttribute('viewBox', `${ed.cx - w / 2} ${ed.cy - h / 2} ${w} ${h}`);
    const m = svg.getScreenCTM(), px = m ? 1 / m.a : 1;
    hs.querySelectorAll('.hv').forEach((c) => c.setAttribute('r', 7 * px));
    hs.querySelectorAll('.hh').forEach((c) => c.setAttribute('r', 18 * px));
  }
  function draw() {
    poly.setAttribute('points', ed.c.map((p) => p.join(',')).join(' '));
    hs.querySelectorAll('circle').forEach((e) => { const p = ed.c[+e.dataset.i]; e.setAttribute('cx', p[0]); e.setAttribute('cy', p[1]); e.classList.toggle('sel', +e.dataset.i === ed.sel); });
    view();
  }
  function toImg(ev) { const pt = svg.createSVGPoint(); pt.x = ev.clientX; pt.y = ev.clientY; const p = pt.matrixTransform(svg.getScreenCTM().inverse()); return [p.x, p.y]; }
  function drawLoupe(i) {
    if (!ed.bmp) return;
    const p = ed.c[i], R = 24, W = loupe.width;
    lctx.save(); lctx.clearRect(0, 0, W, W); lctx.beginPath(); lctx.arc(W / 2, W / 2, W / 2, 0, 7); lctx.clip();
    lctx.fillStyle = '#000'; lctx.fillRect(0, 0, W, W); lctx.imageSmoothingEnabled = false;
    lctx.drawImage(ed.bmp, p[0] - R, p[1] - R, 2 * R, 2 * R, 0, 0, W, W);
    lctx.strokeStyle = '#34d399'; lctx.lineWidth = 2; lctx.beginPath();
    for (const n of [ed.c[(i + 1) % 4], ed.c[(i + 3) % 4]]) { const dx = n[0] - p[0], dy = n[1] - p[1], L = Math.hypot(dx, dy) || 1; lctx.moveTo(W / 2, W / 2); lctx.lineTo(W / 2 + dx / L * W, W / 2 + dy / L * W); }
    lctx.stroke(); lctx.strokeStyle = '#fff'; lctx.lineWidth = 1; lctx.beginPath();
    lctx.moveTo(W / 2 - 12, W / 2); lctx.lineTo(W / 2 + 12, W / 2); lctx.moveTo(W / 2, W / 2 - 12); lctx.lineTo(W / 2, W / 2 + 12); lctx.stroke(); lctx.restore();
    const right = p[0] > ed.s.w / 2; loupe.style.left = right ? '10px' : 'auto'; loupe.style.right = right ? 'auto' : '10px'; loupe.style.display = 'block';
  }
  const clampP = (p) => [Math.min(ed.s.w, Math.max(0, p[0])), Math.min(ed.s.h, Math.max(0, p[1]))];
  function pushUndo() { ed.undo.push(ed.c.map((p) => p.slice())); if (ed.undo.length > 50) ed.undo.shift(); }

  svg.addEventListener('pointerdown', (ev) => {
    if (!ed.s) return; svg.setPointerCapture(ev.pointerId);
    const t = ev.target;
    if (t.classList && t.classList.contains('hh')) {
      const i = +t.dataset.i, p = toImg(ev); pushUndo();
      ed.drag = i; ed.sel = i; ed.off = [ed.c[i][0] - p[0], ed.c[i][1] - p[1]]; drawLoupe(i); draw();
    } else ed.pan = { x: ev.clientX, y: ev.clientY };
  });
  svg.addEventListener('pointermove', (ev) => {
    if (ed.drag >= 0) { const p = toImg(ev); ed.c[ed.drag] = clampP([p[0] + ed.off[0], p[1] + ed.off[1]]); draw(); drawLoupe(ed.drag); }
    else if (ed.pan && ed.zoom > 1) { const u = 1 / svg.getScreenCTM().a; ed.cx -= (ev.clientX - ed.pan.x) * u; ed.cy -= (ev.clientY - ed.pan.y) * u; ed.pan = { x: ev.clientX, y: ev.clientY }; view(); }
  });
  const up = () => { if (ed.drag >= 0) { ed.drag = -1; loupe.style.display = 'none'; changed(); } ed.pan = null; };
  svg.addEventListener('pointerup', up); svg.addEventListener('pointercancel', up);
  svg.addEventListener('wheel', (ev) => {
    if (!ed.s) return; ev.preventDefault();
    const p = toImg(ev), z0 = ed.zoom; ed.zoom = Math.min(20, Math.max(1, ed.zoom * (ev.deltaY < 0 ? 1.25 : 0.8)));
    const k = 1 - z0 / ed.zoom; ed.cx += (p[0] - ed.cx) * k; ed.cy += (p[1] - ed.cy) * k; view();
  }, { passive: false });
  window.addEventListener('resize', () => { if (ed.s) view(); });

  // save: debounced PUT; the server bumps the version and the renderer re-saves the JPEG
  let saveT = null, pending = null;
  function changed() { pending = { corners: ed.c.map((p) => p.slice()), id: ed.s.id }; clearTimeout(saveT); saveT = setTimeout(flushSave, 350); preview(); }
  async function flushSave() {
    clearTimeout(saveT); if (!pending) return;
    const p = pending; pending = null;
    const body = {}; if (p.corners) body.corners = p.corners; if (p.rot != null) body.rot = p.rot;
    const r = await fetch(`${API}/${p.id}`, { method: 'PUT', keepalive: true, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (r.ok) { const s = await r.json(), i = scans.findIndex((x) => x.id === s.id); if (i >= 0) scans[i] = s; if (ed.s && ed.s.id === s.id) ed.s = scans[i]; renderGrid(); kickRenderer(); }
    else toast('Could not save the change');
  }
  let pvT = null;
  function preview() {
    clearTimeout(pvT);
    pvT = setTimeout(() => {
      if (!ed.bmp || !cv) return;
      const c = warp(ed.bmp, ed.s.w, ed.s.h, ed.c, ed.s.rot || 0, 1400, 3000), pv = $('#pv');
      pv.width = c.width; pv.height = c.height; pv.getContext('2d').drawImage(c, 0, 0); c.width = 0;
    }, 60);
  }
  async function step(d) { if (!ed.s) return; const i = scans.indexOf(scans.find((x) => x.id === ed.s.id)) + d; if (i >= 0 && i < scans.length) openEditor(scans[i].id); }
  async function rotate() { if (!ed.s) return; await flushSave(); ed.s.rot = ((ed.s.rot || 0) + 1) % 4; pending = { id: ed.s.id, rot: ed.s.rot }; await flushSave(); preview(); }
  async function autoFit() {
    if (!ed.bmp || !cv) return;
    const c = findCorners(ed.bmp, ed.s.w, ed.s.h);
    if (!c) return toast('Couldn’t find the edges. Drag the dots by hand.');
    pushUndo(); ed.c = c; draw(); changed(); toast('Corners re-fitted');
  }
  function undo() { if (!ed.undo.length) return; ed.c = ed.undo.pop(); draw(); changed(); }
  async function del() {
    if (!ed.s || !confirm(`Delete ${fileName(ed.s)}? Its files move to the "deleted" folder.`)) return;
    const id = ed.s.id, i = scans.findIndex((x) => x.id === id);
    pending = null; await fetch(`${API}/${id}`, { method: 'DELETE' });
    scans.splice(i, 1); renderGrid();
    if (scans.length) openEditor(scans[Math.min(i, scans.length - 1)].id); else closeEditor();
  }
  $('#edClose').onclick = closeEditor; $('#edPrev').onclick = () => step(-1); $('#edNext').onclick = () => step(1);
  $('#edRot').onclick = rotate; $('#edAuto').onclick = autoFit; $('#edUndo').onclick = undo; $('#edDel').onclick = del;
  document.addEventListener('keydown', (ev) => {
    if (!ed.s) return;
    const k = ev.key;
    if (k === 'Escape') return closeEditor();
    if (k === 'PageDown') { ev.preventDefault(); return step(1); }
    if (k === 'PageUp') { ev.preventDefault(); return step(-1); }
    if ((ev.ctrlKey || ev.metaKey) && k.toLowerCase() === 'z') { ev.preventDefault(); return undo(); }
    if (k === 'r' || k === 'R') return rotate();
    if (k === 'a' || k === 'A') return autoFit();
    if (k === 'Delete') return del();
    if (k >= '1' && k <= '4') { ed.sel = +k - 1; draw(); return; }
    if (k === 'Tab') { ev.preventDefault(); ed.sel = (ed.sel + (ev.shiftKey ? 3 : 1)) % 4; draw(); return; }
    const mv = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[k];
    if (mv) {
      ev.preventDefault(); const n = ev.shiftKey ? 10 : 1;
      if (!ev.repeat) pushUndo();
      ed.c[ed.sel] = clampP([ed.c[ed.sel][0] + mv[0] * n, ed.c[ed.sel][1] + mv[1] * n]); draw(); drawLoupe(ed.sel);
      clearTimeout(ed.lt); ed.lt = setTimeout(() => (loupe.style.display = 'none'), 900); changed();
    }
  });
  window.addEventListener('beforeunload', () => { if (pending) flushSave(); });

  /* ---------- boot ---------- */
  (async function boot() {
    try { hello = await (await fetch('/api/hello')).json(); } catch (e) { $('#folder').textContent = 'This page only works through the laptop server (start.bat).'; return; }
    await refresh();
    cv = await initCV(); window.__cv = cv;
    kickRenderer();
    setInterval(refresh, 1500);
  })();
  window.__desk = { get scans() { return scans; } };
})();
