"""Album Scanner: compare corner/edge detectors on YOUR photos.

    photos/      put your camera shots here (JPG/PNG)
    truth.json   the real corners, made with mark.bat (optional, but needed for scores)
    results/     report.html + overlays (open the report in a browser)

Every method gets the same image (EXIF-rotated, long side 2000 px) and must return the four
corners of the ONE photo you were aiming at. Scores compare those corners with truth.json.
"""
import json, os, sys, time, subprocess, html, math, socket

# ---- offline guard: nothing in this script may talk to the internet. Every model runs on this
# laptop from the files in models/. Any attempt to connect anywhere except this computer fails.
_LOCAL = ('127.0.0.1', '::1', 'localhost')
def _no_network(connect):
    def guarded(self, addr, *a):
        if isinstance(addr, tuple) and str(addr[0]) not in _LOCAL:
            raise OSError(f'Blocked: the comparison runs offline (tried to reach {addr[0]})')
        return connect(self, addr, *a)
    return guarded
socket.socket.connect = _no_network(socket.socket.connect)
socket.socket.connect_ex = _no_network(socket.socket.connect_ex)
os.environ.update({'HF_HUB_OFFLINE': '1', 'TRANSFORMERS_OFFLINE': '1', 'NO_PROXY': '*'})

import numpy as np
import cv2
import onnxruntime as ort
from PIL import Image, ImageOps
from bench_files import unpack_zips, list_photos, photo_path, app_corners

HERE = os.path.dirname(os.path.abspath(__file__))
APP = os.path.dirname(HERE)  # the album-scanner app folder (opencv.js, detect.js)
PHOTOS = os.environ.get('BENCH_PHOTOS') or os.path.join(HERE, 'photos')
MODELS = os.path.join(HERE, 'models')
OUT = os.environ.get('BENCH_OUT') or os.path.join(HERE, 'results')
WORK = 2000
ort.set_default_logger_severity(3)
MEAN = np.array([0.485, 0.456, 0.406], np.float32)
STD = np.array([0.229, 0.224, 0.225], np.float32)

# ---------------------------------------------------------------- geometry
def order(q):
    q = np.asarray(q, np.float64).reshape(4, 2)
    c = q.mean(0)
    a = np.arctan2(q[:, 1] - c[1], q[:, 0] - c[0])
    q = q[np.argsort(a)]
    k = int(np.argmin(q.sum(1)))
    return np.roll(q, -k, 0)

def poly_iou(a, b):
    a = order(a).astype(np.float32); b = order(b).astype(np.float32)
    try:
        inter, _ = cv2.intersectConvexConvex(a, b)
    except cv2.error:
        return 0.0
    ua = cv2.contourArea(a) + cv2.contourArea(b) - inter
    return float(inter / ua) if ua > 0 else 0.0

def corner_errors(pred, truth):
    """Corner distances in % of the photo's diagonal, best over corner orderings."""
    p, t = order(pred), order(truth)
    diag = (np.linalg.norm(t[0] - t[2]) + np.linalg.norm(t[1] - t[3])) / 2
    best = None
    for flip in (False, True):
        pp = p[::-1] if flip else p
        for k in range(4):
            e = np.linalg.norm(np.roll(pp, k, 0) - t, axis=1) / diag * 100
            if best is None or e.mean() < best.mean():
                best = e
    return best

def mask_to_quad(mask, center_pick=True):
    """Binary mask -> 4 corners of the region at (or nearest) the image centre."""
    m = (mask > 0.5).astype(np.uint8)
    n, lab, stats, cents = cv2.connectedComponentsWithStats(m, 8)
    if n <= 1:
        return None
    h, w = m.shape
    cy, cx = h // 2, w // 2
    if center_pick and lab[cy, cx] > 0:
        k = lab[cy, cx]
    else:
        areas = stats[1:, cv2.CC_STAT_AREA]
        if center_pick:  # nearest sizeable blob to the centre
            ok = [i + 1 for i, a in enumerate(areas) if a > 0.02 * h * w]
            if not ok:
                return None
            k = min(ok, key=lambda i: math.hypot(cents[i][0] - cx, cents[i][1] - cy))
        else:
            k = int(np.argmax(areas)) + 1
    reg = (lab == k).astype(np.uint8)
    if reg.sum() < 0.02 * h * w:
        return None
    cs, _ = cv2.findContours(reg, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    c = max(cs, key=cv2.contourArea)
    hull = cv2.convexHull(c)
    try:
        q = cv2.approxPolyN(hull, 4, ensure_convex=True)
        q = q.reshape(-1, 2)
        if len(q) == 4:
            return q.astype(np.float64)
    except (cv2.error, AttributeError):
        pass
    return cv2.boxPoints(cv2.minAreaRect(hull)).astype(np.float64)

# ---------------------------------------------------------------- models
SESS = {}
def sess(name):
    if name not in SESS:
        SESS[name] = ort.InferenceSession(os.path.join(MODELS, name), providers=['CPUExecutionProvider'])
    return SESS[name]

def m_doccornernet(img):
    h, w = img.shape[:2]
    x = cv2.resize(img, (224, 224), interpolation=cv2.INTER_AREA).astype(np.float32) / 255
    x = ((x - MEAN) / STD)[None]
    coords, score = sess('doccornernet_lean.ort').run(None, {'input': x})
    return coords.reshape(4, 2) * [w, h]

def m_lded(img):
    h, w = img.shape[:2]
    pad = int(0.05 * (h + w))
    p = cv2.copyMakeBorder(img, pad, pad, pad, pad, cv2.BORDER_CONSTANT, value=(0, 0, 0))
    ph, pw = p.shape[:2]
    x = cv2.resize(p, (512, 512), interpolation=cv2.INTER_AREA).astype(np.float32) / 255
    x = ((x - MEAN) / STD).transpose(2, 0, 1)[None]
    corners, conf = sess('lded.onnx').run(None, {'image': x})
    return corners[0] * [pw, ph] - pad

def docaligner_heat(model):
    def f(img):
        h, w = img.shape[:2]
        x = cv2.resize(img[:, :, ::-1], (256, 256), interpolation=cv2.INTER_AREA)  # BGR, as the package reads images
        x = (x.transpose(2, 0, 1).astype(np.float32) / 255)[None]
        hm = sess(model).run(None, {'img': x})[0][0]
        pts = []
        for i in range(4):
            m = cv2.resize(hm[i], (w, h))
            b = (m >= 0.3).astype(np.uint8)
            n, lab, st, ce = cv2.connectedComponentsWithStats(b, 8)
            if n <= 1:
                return None
            k = int(np.argmax(st[1:, cv2.CC_STAT_AREA])) + 1
            pts.append(ce[k])
        return np.array(pts)
    return f

def m_docaligner_point(img):
    h, w = img.shape[:2]
    x = cv2.resize(img[:, :, ::-1], (256, 256), interpolation=cv2.INTER_AREA)
    x = (x.transpose(2, 0, 1).astype(np.float32) / 255)[None]
    pts, has = sess('lcnet050_p_multi_decoder_l3_d64_256_fp32.onnx').run(None, {'img': x})
    if has[0, 0] <= 0.5:
        return None
    return pts.reshape(4, 2) * [w, h]

def rembg_style(model, size, mean, std, sigmoid=False, minmax=False):
    def f(img):
        h, w = img.shape[:2]
        x = cv2.resize(img, (size, size), interpolation=cv2.INTER_LANCZOS4).astype(np.float32)
        x = x / max(x.max(), 1e-6)
        x = ((x - np.array(mean, np.float32)) / np.array(std, np.float32)).transpose(2, 0, 1)[None]
        s = sess(model)
        y = s.run([s.get_outputs()[0].name], {s.get_inputs()[0].name: x})[0][0, 0]
        if sigmoid:
            y = 1 / (1 + np.exp(-y))
        if minmax:
            y = (y - y.min()) / max(y.max() - y.min(), 1e-6)
        return mask_to_quad(cv2.resize(y, (w, h)))
    return f

def sam(encoder, decoder):
    """Segment Anything with 5 clicks around the frame centre ("the thing I'm aiming at").
    Input layout matches rembg's exported models: image placed in a 684x1024 canvas, raw RGB 0-255."""
    IH, IW = 684, 1024
    P5 = [(0, 0), (.1, .1), (-.1, .1), (.1, -.1), (-.1, -.1)]
    def f(img):
        h, w = img.shape[:2]
        s = min(IW / w, IH / h)
        im = cv2.resize(img, (round(w * s), round(h * s)), interpolation=cv2.INTER_AREA)
        canvas = np.zeros((IH, IW, 3), np.float32); canvas[:im.shape[0], :im.shape[1]] = im
        emb = sess(encoder).run(None, {'input_image': canvas})[0]
        pts = [[w / 2 * s + dx * w * s, h / 2 * s + dy * h * s] for dx, dy in P5] + [[0, 0]]
        m, iou, _ = sess(decoder).run(None, {
            'image_embeddings': emb, 'point_coords': np.array([pts], np.float32),
            'point_labels': np.array([[1] * len(P5) + [-1]], np.float32),
            'mask_input': np.zeros((1, 1, 256, 256), np.float32), 'has_mask_input': np.zeros(1, np.float32),
            'orig_im_size': np.array([IH, IW], np.float32)})
        q = mask_to_quad((m[0, 0] > 0).astype(np.float32)[:im.shape[0], :im.shape[1]])
        return None if q is None else q / s
    return f

METHODS = [
    # name, function, where it could run, licence note
    ('DocCornerNet LEAN (scanic)', m_doccornernet, 'phone (1.9 MB)', 'MIT code'),
    ('LDED', m_lded, 'phone, slow (4.8 MB)', 'no licence published'),
    ('DocAligner lcnet100', docaligner_heat('lcnet100_h_e_bifpn_256_fp32.onnx'), 'phone (4.8 MB)', 'Apache-2.0'),
    ('DocAligner fastvit_t8', docaligner_heat('fastvit_t8_h_e_bifpn_256_fp32.onnx'), 'phone? (13 MB)', 'Apache-2.0'),
    ('DocAligner fastvit_sa24', docaligner_heat('fastvit_sa24_h_e_bifpn_256_fp32.onnx'), 'laptop (83 MB)', 'Apache-2.0'),
    ('DocAligner point lcnet050', m_docaligner_point, 'phone (4.9 MB)', 'Apache-2.0'),
    ('U2-Net small (u2netp)', rembg_style('u2netp.onnx', 320, MEAN, STD, minmax=True), 'phone (4.6 MB)', 'Apache-2.0'),
    ('U2-Net', rembg_style('u2net.onnx', 320, MEAN, STD, minmax=True), 'laptop (176 MB)', 'Apache-2.0'),
    ('IS-Net general', rembg_style('isnet-general-use.onnx', 1024, MEAN, [1, 1, 1], minmax=True), 'laptop (179 MB)', 'Apache-2.0'),
    ('BiRefNet lite', rembg_style('BiRefNet-general-bb_swin_v1_tiny-epoch_232.onnx', 1024, MEAN, STD, sigmoid=True), 'laptop (224 MB)', 'MIT'),
    ('BiRefNet', rembg_style('BiRefNet-general-epoch_244.onnx', 1024, MEAN, STD, sigmoid=True), 'laptop (973 MB)', 'MIT'),
    ('MobileSAM, centre clicks', sam('mobile_sam.encoder.onnx', 'sam_vit_h_4b8939.decoder.onnx'), 'laptop / phone still (44 MB)', 'Apache-2.0'),
    ('SAM ViT-B, centre clicks', sam('sam_vit_b_01ec64.encoder.onnx', 'sam_vit_b_01ec64.decoder.onnx'), 'laptop (376 MB)', 'Apache-2.0'),
]

# ---------------------------------------------------------------- classical + refinement (the app's own JS)
NODE_JS = r"""
// offline guard: no sockets, no fetch. The detector only reads opencv.js and detect.js from disk.
require('net').Socket.prototype.connect = function () { throw new Error('Blocked: the comparison runs offline'); };
globalThis.fetch = () => Promise.reject(new Error('Blocked: the comparison runs offline'));
const fs = require('fs'), path = require('path');
const [APP, JOB] = process.argv.slice(2);
const cvm = require(path.join(APP, 'opencv.js'));
require(path.join(APP, 'detect.js'));
const D = globalThis.Detector;
(async () => {
  const cv = await new Promise((r) => { if (cvm.Mat) r(cvm); else cvm.then((m) => { delete m.then; r(m); }); });
  const jobs = JSON.parse(fs.readFileSync(JOB, 'utf8')), out = {};
  for (const j of jobs) {
    const rgba = fs.readFileSync(j.rgba), gray = new Uint8Array(fs.readFileSync(j.gray));
    const r = { refined: {} };
    if (j.classical) {
      const t = Date.now();
      const m = new cv.Mat(j.h1, j.w1, cv.CV_8UC4); m.data.set(rgba);
      const det = D.detect(cv, m, { minArea: 0.05, margin: 0.003 }); m.delete();
      let q = null;
      if (det) { const k = j.gw / j.w1; q = det.quad.map((p) => [p[0] * k, p[1] * k]); q = D.refine(gray, j.gw, j.gh, q) || q; }
      r.classical = q; r.classical_ms = Date.now() - t;
    }
    for (const [name, q] of Object.entries(j.refine || {})) {
      if (!q) { r.refined[name] = null; continue; }
      const t = Date.now();
      r.refined[name] = D.refine(gray, j.gw, j.gh, D.orderPts(q)) || null;
      r.refined[name + '_ms'] = Date.now() - t;
    }
    out[j.id] = r;
  }
  fs.writeFileSync(JOB + '.out', JSON.stringify(out));
})();
"""

def run_node(jobs, tmp):
    jf = os.path.join(tmp, 'jobs.json'); sf = os.path.join(tmp, 'job.js')
    json.dump(jobs, open(jf, 'w'))
    open(sf, 'w').write(NODE_JS)
    subprocess.run(['node', '--max-old-space-size=4096', sf, APP, jf], check=True)
    return json.load(open(jf + '.out'))

# ---------------------------------------------------------------- report
def draw(img, truth, pred, path, label):
    h, w = img.shape[:2]
    s = 520 / max(h, w)
    v = cv2.resize(img, (round(w * s), round(h * s)), interpolation=cv2.INTER_AREA)[:, :, ::-1].copy()
    if truth is not None:
        cv2.polylines(v, [np.round(order(truth) * s).astype(np.int32)], True, (80, 220, 80), 2, cv2.LINE_AA)
    if pred is not None:
        cv2.polylines(v, [np.round(order(pred) * s).astype(np.int32)], True, (60, 60, 255), 2, cv2.LINE_AA)
    cv2.imwrite(path, v, [cv2.IMWRITE_JPEG_QUALITY, 80])

def main():
    only = [a for a in sys.argv[1:] if not a.startswith('-')]
    os.makedirs(PHOTOS, exist_ok=True)
    unpack_zips(PHOTOS)
    files = list_photos(PHOTOS)
    truth_all = {}
    tp = os.environ.get('BENCH_TRUTH') or os.path.join(HERE, 'truth.json')
    if os.path.exists(tp):
        truth_all = json.load(open(tp))
    if truth_all and '--all' not in sys.argv:
        skipped = len([f for f in files if f not in truth_all])
        files = [f for f in files if f in truth_all]  # only the photos you marked (use --all for every photo)
        if skipped:
            print(f'Skipping {skipped} photos without marked corners (run with --all to include them).')
    if not files:
        print('No photos in', PHOTOS); return
    os.makedirs(os.path.join(OUT, 'img'), exist_ok=True)
    tmp = os.path.join(OUT, 'tmp'); os.makedirs(tmp, exist_ok=True)
    methods = [m for m in METHODS if not only or any(o.lower() in m[0].lower() for o in only)]
    print(f'{len(files)} photos, {len(methods)} models (+ the current app detector), {len(truth_all)} with marked corners\n')

    cache_file = os.path.join(OUT, 'cache.json')
    cache = json.load(open(cache_file)) if os.path.exists(cache_file) else {}
    if '--finished' in sys.argv:  # only photos every model has already been run on (e.g. after a stopped run)
        def done(f):
            pf = photo_path(PHOTOS, f); c = cache.get(f'{f}|{os.path.getsize(pf)}|{os.path.getmtime(pf)}', {})
            return all(m[0] in c for m in methods)
        files = [f for f in files if done(f)]
        print(f'Using the {len(files)} photos that already have results from every model.')
        if not files: return
    preds = {}  # file -> method -> (quad in WORK coords or None, ms)
    imgs = {}
    jobs = []
    for fi, f in enumerate(files):
        im = ImageOps.exif_transpose(Image.open(photo_path(PHOTOS, f))).convert('RGB')
        W0, H0 = im.size
        s = min(1, WORK / max(W0, H0))
        work = np.asarray(im.resize((round(W0 * s), round(H0 * s)), Image.LANCZOS))
        imgs[f] = (work, s, (W0, H0))
        gh, gw = work.shape[:2]
        s1 = 1280 / max(gw, gh)
        w1, h1 = round(gw * s1), round(gh * s1)
        rgba = cv2.cvtColor(cv2.resize(work, (w1, h1), interpolation=cv2.INTER_AREA), cv2.COLOR_RGB2RGBA)
        gray = cv2.cvtColor(work, cv2.COLOR_RGB2GRAY)
        rp, gp = os.path.join(tmp, f'{fi}.rgba'), os.path.join(tmp, f'{fi}.gray')
        rgba.tofile(rp); gray.tofile(gp)
        preds[f] = {}
        pf = photo_path(PHOTOS, f)
        key = f'{f}|{os.path.getsize(pf)}|{os.path.getmtime(pf)}'
        for name, fn, _, _ in methods:
            c = cache.get(key, {}).get(name)
            if c is not None:
                preds[f][name] = (None if c[0] is None else np.array(c[0]), c[1]); continue
            t = time.perf_counter()
            try:
                q = fn(work)
                q = None if q is None or not np.all(np.isfinite(q)) else np.asarray(q, np.float64).reshape(4, 2)
            except Exception as e:
                print(f'  {name} failed on {f}: {e}'); q = None
            preds[f][name] = (q, (time.perf_counter() - t) * 1000)
            cache.setdefault(key, {})[name] = (None if q is None else q.tolist(), preds[f][name][1])
        json.dump(cache, open(cache_file, 'w'))
        jobs.append({'id': f, 'rgba': rp, 'gray': gp, 'w1': w1, 'h1': h1, 'gw': gw, 'gh': gh, 'classical': True,
                     'refine': {n: (None if q is None else q.tolist()) for n, (q, _) in preds[f].items()}})
        print(f'  [{fi + 1}/{len(files)}] {f}')
    print('  running the app\'s own detector and edge refinement…')
    js = run_node(jobs, tmp)
    for f in files:
        r = js[f]
        preds[f]['Current app detector'] = (None if r['classical'] is None else np.array(r['classical']), r['classical_ms'])
        for name, _, _, _ in methods:
            q = r['refined'].get(name)
            base_ms = preds[f][name][1]
            preds[f][name + ' + edge refine'] = (None if q is None else np.array(q), base_ms + r['refined'].get(name + '_ms', 0))

    # what the phone app itself saved for this shot (only for app exports with full camera frames)
    app = app_corners(PHOTOS)
    has_app = any(f in app for f in files)
    if has_app:
        for f in files:
            a, (work, s, (W0, H0)) = app.get(f), imgs[f]
            q = None
            if a and abs(W0 / a['frame'][0] - H0 / a['frame'][1]) < 0.02 * W0 / a['frame'][0]:
                q = np.array(a['corners'], np.float64) * (W0 / a['frame'][0]) * s
            preds[f]['Phone app (as scanned)'] = (q, 0.0)

    names = (['Phone app (as scanned)'] if has_app else []) + ['Current app detector'] + [n for m in methods for n in (m[0], m[0] + ' + edge refine')]
    info = {m[0]: (m[2], m[3]) for m in methods}
    info['Current app detector'] = ('phone (in the app now)', 'Apache-2.0 (OpenCV)')
    info['Phone app (as scanned)'] = ('what your phone saved, live', 'yours')

    # ---- scores
    rows = []
    for n in names:
        errs, ious, ms, miss = [], [], [], 0
        for f in files:
            q, t = preds[f][n]; ms.append(t)
            tr = truth_all.get(f)
            if tr is None:
                continue
            tr = np.array(tr) * imgs[f][1]
            if q is None:
                miss += 1; errs.append(np.array([100.0] * 4)); ious.append(0.0); continue
            errs.append(corner_errors(q, tr)); ious.append(poly_iou(q, tr))
        nt = len(errs)
        row = {'name': n, 'where': info.get(n.replace(' + edge refine', ''), ('', ''))[0], 'lic': info.get(n.replace(' + edge refine', ''), ('', ''))[1],
               'ms': float(np.median(ms)), 'n': nt, 'miss': miss}
        if nt:
            mx = np.array([e.max() for e in errs])
            row.update({'good': float((mx < 1).mean() * 100), 'ok': float((mx < 3).mean() * 100),
                        'med': float(np.median([e.mean() for e in errs])), 'iou': float(np.mean(ious))})
        rows.append(row)
    if truth_all:
        rows.sort(key=lambda r: (-r.get('ok', 0), -r.get('good', 0), r.get('med', 999)))

    # ---- overlays + html
    cols = [r['name'] for r in rows]
    for fi, f in enumerate(files):
        work, s, _ = imgs[f]
        tr = truth_all.get(f)
        tr = None if tr is None else np.array(tr) * s
        for ci, n in enumerate(cols):
            draw(work, tr, preds[f][n][0], os.path.join(OUT, 'img', f'{fi}_{ci}.jpg'), n)
    H = ['<!doctype html><meta charset=utf-8><title>Corner detector comparison</title><style>',
         'body{font:14px system-ui;background:#111;color:#eee;margin:20px}table{border-collapse:collapse}td,th{padding:5px 9px;border-bottom:1px solid #333;text-align:right}',
         'th{position:sticky;top:0;background:#222}td:first-child,th:first-child{text-align:left}tr.best td{background:#173d2c}.dim{color:#999}',
         '.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:10px}.grid figure{margin:0}.grid img{width:100%}figcaption{font-size:12px;color:#bbb}',
         'h2{margin-top:36px}</style>',
         '<p><a href="disagree.html" style="color:#7dd3fc">Open the photos where the models disagree most ▸</a></p>',
         f'<h1>Which detector finds your photos best?</h1><p class=dim>{len(files)} photos · {len(truth_all)} with marked corners · green = your corners, red = the detector\'s · laptop CPU times</p>']
    if truth_all:
        H.append('<p><b>Success</b> = every corner within 3% of the photo\'s diagonal (usable). <b>Exact</b> = within 1% (no fixing needed). <b>Missed</b> = found nothing.</p>')
    H.append('<table><tr><th>Method</th><th>Success</th><th>Exact</th><th>Median corner error</th><th>Overlap (IoU)</th><th>Missed</th><th>Time / photo</th><th>Could run on</th><th>Licence</th></tr>')
    for i, r in enumerate(rows):
        if 'ok' in r:
            H.append(f"<tr class={'best' if i == 0 else ''}><td>{html.escape(r['name'])}</td><td>{r['ok']:.0f}%</td><td>{r['good']:.0f}%</td><td>{r['med']:.2f}%</td><td>{r['iou']:.3f}</td><td>{r['miss']}</td><td>{r['ms']:.0f} ms</td><td class=dim>{html.escape(r['where'])}</td><td class=dim>{html.escape(r['lic'])}</td></tr>")
        else:
            H.append(f"<tr><td>{html.escape(r['name'])}</td><td colspan=5 class=dim>mark corners for scores</td><td>{r['ms']:.0f} ms</td><td class=dim>{html.escape(r['where'])}</td><td class=dim>{html.escape(r['lic'])}</td></tr>")
    H.append('</table>')
    for fi, f in enumerate(files):
        H.append(f'<h2>{html.escape(f)}</h2><div class=grid>')
        tr = truth_all.get(f)
        for ci, n in enumerate(cols):
            q = preds[f][n][0]
            cap = html.escape(n)
            if tr is not None:
                if q is None: cap += ' · <b>missed</b>'
                else: cap += f' · worst corner {corner_errors(q, np.array(tr) * imgs[f][1]).max():.1f}%'
            H.append(f'<figure><img loading=lazy src="img/{fi}_{ci}.jpg"><figcaption>{cap}</figcaption></figure>')
        H.append('</div>')
    open(os.path.join(OUT, 'report.html'), 'w', encoding='utf-8').write('\n'.join(H))
    json.dump({f: {n: (None if q is None else (q / imgs[f][1]).tolist()) for n, (q, _) in preds[f].items()} for f in files},
              open(os.path.join(OUT, 'predictions.json'), 'w'))
    # numbers only (no pictures): the score table plus each photo's worst-corner error per method
    per = {}
    for f in files:
        tr = truth_all.get(f)
        if tr is None:
            continue
        tr = np.array(tr) * imgs[f][1]
        per[f] = {n: (None if preds[f][n][0] is None else round(float(corner_errors(preds[f][n][0], tr).max()), 2)) for n in cols}
    json.dump({'scores': rows, 'worst_corner_error_pct': per}, open(os.path.join(OUT, 'summary.json'), 'w'), indent=1)
    print('\nResults (best first):')
    for r in rows:
        if 'ok' in r:
            print(f"  {r['name']:<44} success {r['ok']:5.1f}%  exact {r['good']:5.1f}%  median err {r['med']:5.2f}%  missed {r['miss']:2d}  {r['ms']:6.0f} ms")
        else:
            print(f"  {r['name']:<44} {r['ms']:6.0f} ms")
    print('\nReport:', os.path.join(OUT, 'report.html'))
    import disagree
    d = disagree.build(PHOTOS, OUT, tp)
    if d: print('Where the models disagree most:', d)

if __name__ == '__main__':
    main()
