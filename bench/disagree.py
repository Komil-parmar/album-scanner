"""Where do the detectors disagree most? Builds results/disagree.html from results/predictions.json:
the photos whose corners differ most between the models you have switched on, each with every
model's outline in its own colour, and a panel to show or hide any model.

    python disagree.py          (compare.py also runs this at the end)
Numbers only are read here; the photos are shown by your browser straight from the photos folder.
"""
import json, os, sys
from PIL import Image, ImageOps

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from bench_files import photo_path

def build(photos_dir, out_dir, truth_file=None):
    pf = os.path.join(out_dir, 'predictions.json')
    if not os.path.exists(pf):
        print('No results yet: run compare first.'); return None
    preds = json.load(open(pf))
    truth = json.load(open(truth_file)) if truth_file and os.path.exists(truth_file) else {}
    models, rows = [], []
    for name, by_model in preds.items():
        f = photo_path(photos_dir, name)
        if not f:
            continue
        w, h = ImageOps.exif_transpose(Image.open(f)).size  # same orientation the browser shows
        for m in by_model:
            if m not in models: models.append(m)
        src = os.path.relpath(f, out_dir).replace(os.sep, '/')
        rows.append({'name': name, 'src': src, 'w': w, 'h': h, 'p': by_model, 'truth': truth.get(name)})
    html = PAGE.replace('/*DATA*/null', json.dumps({'models': models, 'photos': rows}))
    out = os.path.join(out_dir, 'disagree.html')
    open(out, 'w', encoding='utf-8').write(html)
    return out

PAGE = r'''<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Where the detectors disagree</title>
<style>
:root{--bg:#0f1115;--panel:#181b21;--line:#2a2f38;--dim:#9aa3ae;--fg:#eef1f5}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:14px system-ui,Segoe UI,sans-serif}
header{position:sticky;top:0;z-index:5;display:flex;gap:14px;align-items:center;flex-wrap:wrap;padding:10px 16px;background:var(--panel);border-bottom:1px solid var(--line)}
header h1{font-size:16px;margin:0}
header .dim{color:var(--dim)}
button,select{font:inherit;color:inherit;background:#222730;border:1px solid var(--line);border-radius:8px;padding:5px 10px;cursor:pointer}
button.on{background:#2d6a4f;border-color:#2d6a4f}
main{padding:16px;display:grid;grid-template-columns:repeat(auto-fill,minmax(var(--card,420px),1fr));gap:16px}
.card{background:var(--panel);border:1px solid var(--line);border-radius:12px;overflow:hidden}
.card .pic{position:relative;background:#000}
.card img{display:block;width:100%;height:auto}
.card svg{position:absolute;inset:0;width:100%;height:100%;pointer-events:none}
.card .cap{padding:8px 10px;font-size:13px;line-height:1.45}
.card .cap b{font-variant-numeric:tabular-nums}
.card .cap .dim{color:var(--dim)}
.sw{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:4px;vertical-align:-1px}
#panel{position:fixed;right:16px;top:64px;bottom:16px;width:330px;z-index:10;background:var(--panel);border:1px solid var(--line);border-radius:12px;box-shadow:0 10px 30px #000a;display:flex;flex-direction:column}
#panel.hidden{display:none}
#panel .top{display:flex;gap:6px;flex-wrap:wrap;padding:10px;border-bottom:1px solid var(--line)}
#panel .top b{flex-basis:100%;margin-bottom:2px}
#list{overflow:auto;padding:6px 10px}
#list label{display:flex;align-items:center;gap:8px;padding:4px 2px;border-radius:6px;cursor:pointer}
#list label:hover{background:#222730}
#list input{width:16px;height:16px}
#list .sw{width:22px;height:4px;border-radius:2px;margin:0}
#list .sw.dash{background:none!important;border-top:3px dashed currentColor;height:0}
#list .sw.truth{height:6px;background:#fff!important}
body.panel main{margin-right:346px}
.empty{padding:40px;color:var(--dim)}
</style></head><body>
<header>
  <h1>Where the detectors disagree most</h1>
  <span class="dim" id="sub"></span>
  <label>Show <select id="n"><option>6</option><option selected>12</option><option>24</option><option value="9999">all</option></select> photos</label>
  <label>Size <select id="size"><option value="320">small</option><option value="420" selected>medium</option><option value="640">large</option><option value="100%">one per row</option></select></label>
  <button id="toggle" class="on">Models ▸</button>
</header>
<main id="grid"></main>
<div id="panel">
  <div class="top"><b>Models to compare</b>
    <button data-pick="all">All</button><button data-pick="none">None</button>
    <button data-pick="base">Without "+ edge refine"</button><button data-pick="refine">Only "+ edge refine"</button>
  </div>
  <div id="list"></div>
</div>
<script>
const D = /*DATA*/null;
const $ = (s) => document.querySelector(s);
const KEY = 'disagree-visible';
// one clearly different colour per model; its "+ edge refine" variant uses the same colour, dashed
const PALETTE = ['#ff4d4d', '#4dc3ff', '#ffd23f', '#6ee86a', '#ff77e1', '#ff9a3c', '#a98bff', '#3fe0c5', '#c9c98a', '#ff6f91', '#9fd8ff', '#c6ff3f', '#d29a62', '#8c8cff', '#5aa9a0', '#f0b0ff'];
const base = (m) => m.replace(/ \+ edge refine$/, ''), isRefine = (m) => m.endsWith('+ edge refine');
const bases = [...new Set(D.models.map(base))];
const colors = Object.fromEntries(D.models.map((m) => [m, PALETTE[bases.indexOf(base(m)) % PALETTE.length]]));
let visible = new Set(JSON.parse(localStorage.getItem(KEY) || 'null') || D.models.filter((m) => !m.endsWith('+ edge refine')));
if (D.photos.some((p) => p.truth)) visible.add('Your corners');

function order(q) { // clockwise from the top-left corner
  const c = [q.reduce((s, p) => s + p[0], 0) / 4, q.reduce((s, p) => s + p[1], 0) / 4];
  const o = q.slice().sort((a, b) => Math.atan2(a[1] - c[1], a[0] - c[0]) - Math.atan2(b[1] - c[1], b[0] - c[0]));
  let k = 0; o.forEach((p, j) => { if (p[0] + p[1] < o[k][0] + o[k][1]) k = j; });
  return o.slice(k).concat(o.slice(0, k));
}
function worst(a, b) { // worst corner distance between two outlines
  let m = 0; for (let i = 0; i < 4; i++) m = Math.max(m, Math.hypot(a[i][0] - b[i][0], a[i][1] - b[i][1])); return m;
}
function spread(p) { // the two switched-on models that are furthest apart, as % of the photo diagonal
  const qs = D.models.filter((m) => visible.has(m) && p.p[m]).map((m) => [m, order(p.p[m])]);
  const diag = Math.hypot(p.w, p.h); let best = { v: 0, a: null, b: null };
  for (let i = 0; i < qs.length; i++) for (let j = i + 1; j < qs.length; j++) {
    const v = worst(qs[i][1], qs[j][1]) / diag * 100; if (v > best.v) best = { v, a: qs[i][0], b: qs[j][0] };
  }
  best.n = qs.length; best.missed = D.models.filter((m) => visible.has(m) && !p.p[m]);
  return best;
}
function svgFor(p) {
  const sw = Math.max(p.w, p.h) / 300, r = sw * 2.6;
  let s = `<svg viewBox="0 0 ${p.w} ${p.h}" preserveAspectRatio="none">`;
  const poly = (q, col, dash, w = 1) => {
    const o = order(q), pts = o.map((c) => c.join(',')).join(' ');
    s += `<polygon points="${pts}" fill="none" stroke="#000" stroke-opacity=".55" stroke-width="${sw * 2.4 * w}"/>`;
    s += `<polygon points="${pts}" fill="none" stroke="${col}" stroke-width="${sw * w}" ${dash ? `stroke-dasharray="${sw * 5} ${sw * 3}"` : ''}/>`;
    for (const c of o) s += `<circle cx="${c[0]}" cy="${c[1]}" r="${r}" fill="${col}" stroke="#000" stroke-width="${sw * .6}"/>`;
  };
  if (p.truth && visible.has('Your corners')) poly(p.truth, '#ffffff', false, 1.6);
  for (const m of D.models) if (visible.has(m) && p.p[m]) poly(p.p[m], colors[m], isRefine(m));
  return s + '</svg>';
}
const esc = (t) => t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function render() {
  localStorage.setItem(KEY, JSON.stringify([...visible]));
  const ranked = D.photos.map((p) => ({ p, s: spread(p) })).filter((x) => x.s.n >= 2).sort((a, b) => b.s.v - a.s.v);
  const n = +$('#n').value, shown = ranked.slice(0, n);
  $('#sub').textContent = `${D.photos.length} photos · ${[...visible].filter((m) => m !== 'Your corners').length} models switched on · ranked by how far apart the two most different models are`;
  if (!shown.length) { $('#grid').innerHTML = '<div class="empty">Switch on at least two models.</div>'; return; }
  $('#grid').innerHTML = shown.map(({ p, s }) => `<div class="card"><div class="pic"><img loading="lazy" src="${esc(p.src)}">${svgFor(p)}</div>
    <div class="cap"><b>${esc(p.name)}</b> · furthest apart: <b>${s.v.toFixed(1)}%</b> of the diagonal<br>
    <span class="sw" style="background:${colors[s.a]}"></span>${esc(s.a)} <span class="dim">vs</span> <span class="sw" style="background:${colors[s.b]}"></span>${esc(s.b)}
    ${s.missed.length ? `<br><span class="dim">Found nothing: ${s.missed.map(esc).join(', ')}</span>` : ''}</div></div>`).join('');
}
function list() {
  const items = (D.photos.some((p) => p.truth) ? ['Your corners'] : []).concat(D.models);
  $('#list').innerHTML = items.map((m) => `<label><input type="checkbox" data-m="${esc(m)}" ${visible.has(m) ? 'checked' : ''}>
    <span class="sw ${m === 'Your corners' ? 'truth' : isRefine(m) ? 'dash' : ''}" style="background:${colors[m] || '#fff'};color:${colors[m] || '#fff'}"></span>${esc(m)}</label>`).join('');
}
$('#list').addEventListener('change', (e) => { const m = e.target.dataset.m; if (e.target.checked) visible.add(m); else visible.delete(m); render(); });
document.querySelectorAll('[data-pick]').forEach((b) => b.onclick = () => {
  const k = b.dataset.pick, keepTruth = visible.has('Your corners');
  visible = new Set(k === 'all' ? D.models : k === 'none' ? [] : D.models.filter((m) => (k === 'refine') === m.endsWith('+ edge refine')));
  if (keepTruth) visible.add('Your corners');
  list(); render();
});
$('#toggle').onclick = () => { const h = $('#panel').classList.toggle('hidden'); document.body.classList.toggle('panel', !h); $('#toggle').classList.toggle('on', !h); $('#toggle').textContent = h ? 'Models ◂' : 'Models ▸'; };
$('#n').onchange = render;
$('#size').onchange = () => { const v = $('#size').value; document.body.style.setProperty('--card', v.endsWith('%') ? v : v + 'px'); render(); };
document.body.classList.add('panel');
list(); render();
</script></body></html>'''

if __name__ == '__main__':
    photos = os.environ.get('BENCH_PHOTOS') or os.path.join(HERE, 'photos')
    out = os.environ.get('BENCH_OUT') or os.path.join(HERE, 'results')
    tp = os.environ.get('BENCH_TRUTH') or os.path.join(HERE, 'truth.json')
    f = build(photos, out, tp)
    if f: print('Disagreement viewer:', f)
