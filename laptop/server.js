/* Album Scanner — laptop companion.
 *
 * Your phone still takes the photos. This little server, running on your laptop, receives every
 * original capture plus its corners over your Wi-Fi and keeps them in a normal folder:
 *
 *   Pictures/Album Scans/scan_0001.jpg            cropped + straightened (no filters), ready to use
 *   Pictures/Album Scans/originals/scan_0001.jpg  the untouched capture from the phone
 *   Pictures/Album Scans/scans.json               corners, rotation, dates
 *
 * Phone:  https://<laptop-ip>:8443/          (scanner, sends each scan here)
 * Laptop: http://localhost:8080/laptop/desk/  (big-screen gallery + corner editor; it also renders
 *                                              the cropped JPEGs, so keep it open while scanning)
 */
'use strict';
const http = require('http'), https = require('https'), fs = require('fs'), fsp = fs.promises;
const path = require('path'), os = require('os');

const APP_DIR = path.resolve(__dirname, '..');
const OUT = path.resolve(process.env.SCAN_DIR || process.argv[2] || path.join(os.homedir(), 'Pictures', 'Album Scans'));
const HTTPS_PORT = +process.env.HTTPS_PORT || 8443, HTTP_PORT = +process.env.HTTP_PORT || 8080;
const ORIG = path.join(OUT, 'originals'), DEL = path.join(OUT, 'deleted'), DB_FILE = path.join(OUT, 'scans.json');
const CERT_DIR = path.join(__dirname, '.cert');

/* ---------------- storage ---------------- */
let db = { next: 1, scans: [] };
let saving = Promise.resolve();
function save() { // serialised, atomic write
  saving = saving.then(async () => {
    const tmp = DB_FILE + '.tmp';
    await fsp.writeFile(tmp, JSON.stringify(db, null, 1));
    await fsp.rename(tmp, DB_FILE);
  }).catch((e) => console.error('Could not save scans.json:', e.message));
  return saving;
}
const name = (s) => `scan_${String(s.id).padStart(4, '0')}.jpg`;
const pub = (s) => ({ id: s.id, uid: s.uid, created: s.created, w: s.w, h: s.h, corners: s.corners, rot: s.rot, auto: s.auto, glare: s.glare, v: s.v, cv: s.cv, file: name(s) });

/* ---------------- http helpers ---------------- */
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.css': 'text/css' };
function send(res, code, body, type) {
  res.writeHead(code, { 'content-type': type || 'application/json', 'cache-control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const parts = []; let n = 0;
    req.on('data', (c) => { n += c.length; if (n > limit) { reject(new Error('too large')); req.destroy(); } else parts.push(c); });
    req.on('end', () => resolve(Buffer.concat(parts)));
    req.on('error', reject);
  });
}
const isJpeg = (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
function cleanCorners(c, w, h) {
  if (!Array.isArray(c) || c.length !== 4) return null;
  const out = c.map((p) => [Number(p && p[0]), Number(p && p[1])]);
  if (out.some((p) => !isFinite(p[0]) || !isFinite(p[1]) || p[0] < -1 || p[1] < -1 || p[0] > w + 1 || p[1] > h + 1)) return null;
  return out;
}

/* ---------------- API ---------------- */
async function api(req, res, url) {
  const m = url.pathname.match(/^\/api\/scans(?:\/(\d+)(?:\/(original|cropped))?)?$/);
  if (url.pathname === '/api/hello') return send(res, 200, { app: 'album-scanner-laptop', folder: OUT, count: db.scans.length });
  if (!m) return send(res, 404, { error: 'not found' });
  const id = m[1] ? +m[1] : null, sub = m[2];
  const s = id ? db.scans.find((x) => x.id === id) : null;
  if (id && !s) return send(res, 404, { error: 'no such scan' });

  if (!id && req.method === 'GET') return send(res, 200, db.scans.map(pub));

  if (!id && req.method === 'POST') { // new scan from the phone: body = original JPEG, meta in header
    let meta;
    try { meta = JSON.parse(decodeURIComponent(req.headers['x-meta'] || '')); } catch (e) { return send(res, 400, { error: 'bad meta' }); }
    if (!meta || typeof meta.uid !== 'string' || !meta.uid) return send(res, 400, { error: 'missing uid' });
    const dup = db.scans.find((x) => x.uid === meta.uid); // the phone retried an upload we already have
    if (dup) { await readBody(req, 80e6).catch(() => {}); return send(res, 200, pub(dup)); }
    const body = await readBody(req, 80e6);
    if (!isJpeg(body)) return send(res, 400, { error: 'not a JPEG' });
    const w = +meta.w, h = +meta.h, corners = cleanCorners(meta.corners, w, h);
    if (!(w > 0 && h > 0) || !corners) return send(res, 400, { error: 'bad size or corners' });
    const rec = { id: db.next++, uid: meta.uid, created: +meta.created || Date.now(), w, h, corners, rot: (+meta.rot || 0) & 3, auto: !!meta.auto, glare: !!meta.glare, v: 1, cv: 0 };
    await fsp.writeFile(path.join(ORIG, name(rec)), body);
    db.scans.push(rec); await save();
    console.log(`  + ${name(rec)}  ${w}×${h}${rec.auto ? '' : '  (check corners)'}`);
    return send(res, 200, pub(rec));
  }

  if (sub === 'original' && req.method === 'GET') {
    const f = path.join(ORIG, name(s));
    return fs.readFile(f, (e, d) => e ? send(res, 404, { error: 'missing file' }) : send(res, 200, d, 'image/jpeg'));
  }
  if (sub === 'cropped' && req.method === 'GET') {
    return fs.readFile(path.join(OUT, name(s)), (e, d) => e ? send(res, 404, { error: 'not rendered yet' }) : send(res, 200, d, 'image/jpeg'));
  }
  if (sub === 'cropped' && req.method === 'POST') { // the desk page rendered the straightened photo
    const v = +url.searchParams.get('v');
    const body = await readBody(req, 120e6);
    if (!isJpeg(body)) return send(res, 400, { error: 'not a JPEG' });
    if (v !== s.v) return send(res, 409, { error: 'corners changed meanwhile', v: s.v });
    await fsp.writeFile(path.join(OUT, name(s)), body);
    s.cv = v; await save();
    return send(res, 200, pub(s));
  }
  if (!sub && req.method === 'PUT') { // corners / rotation changed (phone or laptop)
    let b; try { b = JSON.parse((await readBody(req, 1e5)).toString()); } catch (e) { return send(res, 400, { error: 'bad json' }); }
    if (b.corners) { const c = cleanCorners(b.corners, s.w, s.h); if (!c) return send(res, 400, { error: 'bad corners' }); s.corners = c; s.auto = true; }
    if (b.rot != null) s.rot = (+b.rot || 0) & 3;
    s.v++; await save();
    return send(res, 200, pub(s));
  }
  if (!sub && req.method === 'DELETE') { // never destroys anything: files move to deleted/
    for (const [from, to] of [[path.join(ORIG, name(s)), path.join(DEL, 'original_' + name(s))], [path.join(OUT, name(s)), path.join(DEL, name(s))]]) {
      await fsp.rename(from, to).catch(() => {});
    }
    db.scans = db.scans.filter((x) => x !== s); await save();
    console.log(`  - ${name(s)} moved to deleted/`);
    return send(res, 200, { ok: true });
  }
  return send(res, 405, { error: 'method not allowed' });
}

/* ---------------- static files (the phone app + the desk page) ---------------- */
function serveStatic(req, res, url) {
  let p = decodeURIComponent(url.pathname);
  if (p.endsWith('/')) p += 'index.html';
  const f = path.resolve(APP_DIR, '.' + p);
  if (!f.startsWith(APP_DIR + path.sep) || f.includes(`${path.sep}.cert`) || f.includes(`${path.sep}node_modules`)) return send(res, 403, 'forbidden', 'text/plain');
  fs.readFile(f, (e, d) => {
    if (e) return send(res, 404, 'not found', 'text/plain');
    res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream', 'cache-control': p.endsWith('opencv.js') ? 'max-age=86400' : 'no-cache' });
    res.end(d);
  });
}
function handler(req, res) {
  const url = new URL(req.url, 'http://x');
  if (url.pathname.startsWith('/api/')) return api(req, res, url).catch((e) => { console.error(e); send(res, 500, { error: e.message }); });
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'method not allowed', 'text/plain');
  serveStatic(req, res, url);
}

/* ---------------- certificate (the phone's camera only works over https) ---------------- */
function lanIPs() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) for (const a of list || []) {
    if (a.family === 'IPv4' && !a.internal) out.push(a.address);
  }
  const rank = (ip) => (/^192\.168\./.test(ip) ? 0 : /^10\./.test(ip) ? 1 : /^172\.(1[6-9]|2\d|3[01])\./.test(ip) ? 2 : 3);
  return out.sort((a, b) => rank(a) - rank(b));
}
async function certFor(ips) {
  const kf = path.join(CERT_DIR, 'key.pem'), cf = path.join(CERT_DIR, 'cert.pem'), mf = path.join(CERT_DIR, 'ips.json');
  try {
    const had = JSON.parse(fs.readFileSync(mf, 'utf8'));
    if (ips.every((ip) => had.includes(ip))) return { key: fs.readFileSync(kf), cert: fs.readFileSync(cf) };
  } catch (e) { }
  const selfsigned = require('selfsigned');
  const alt = [{ type: 2, value: 'localhost' }, { type: 7, ip: '127.0.0.1' }, ...ips.map((ip) => ({ type: 7, ip }))];
  const pems = await selfsigned.generate([{ name: 'commonName', value: 'Album Scanner (this laptop)' }], {
    days: 3650, keySize: 2048, algorithm: 'sha256',
    extensions: [{ name: 'basicConstraints', cA: false }, { name: 'keyUsage', digitalSignature: true, keyEncipherment: true }, { name: 'extKeyUsage', serverAuth: true }, { name: 'subjectAltName', altNames: alt }],
  });
  fs.mkdirSync(CERT_DIR, { recursive: true });
  fs.writeFileSync(kf, pems.private); fs.writeFileSync(cf, pems.cert); fs.writeFileSync(mf, JSON.stringify(ips));
  return { key: pems.private, cert: pems.cert };
}

/* ---------------- start ---------------- */
// If a port is taken by another program, use the next free one.
function listen(server, port, host) {
  return new Promise((resolve, reject) => {
    const tryPort = (p, left) => {
      server.once('error', (e) => { if (e.code === 'EADDRINUSE' && left > 0) tryPort(p + 1, left - 1); else reject(e); });
      server.listen(p, host, () => resolve(server.address().port));
    };
    tryPort(port, 20);
  });
}
(async () => {
  for (const d of [OUT, ORIG, DEL]) fs.mkdirSync(d, { recursive: true });
  try { db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); } catch (e) { if (fs.existsSync(DB_FILE)) { console.error('scans.json is unreadable; fix or move it, then start again.'); process.exit(1); } }
  const ips = lanIPs();
  const tls = await certFor(ips);
  const hp = await listen(https.createServer(tls, handler), HTTPS_PORT, '0.0.0.0');
  const lp = await listen(http.createServer(handler), HTTP_PORT, '127.0.0.1');
  const phone = ips.length ? `https://${ips[0]}:${hp}/` : `(no Wi-Fi address found) https://<this-laptop-ip>:${hp}/`;
  console.log('\nAlbum Scanner, laptop companion');
  console.log('  Saving to      ' + OUT + `  (${db.scans.length} scans so far)`);
  console.log('  On this laptop http://localhost:' + lp + '/laptop/desk/   ← keep this open: it shows the scans and saves the cropped photos');
  console.log('  On your phone  ' + phone);
  for (const ip of ips.slice(1)) console.log('                 https://' + ip + ':' + hp + '/');
  console.log('\n  First time on the phone: Chrome warns the connection isn\'t private (the certificate is made');
  console.log('  by this laptop, not a public authority). Tap "Advanced", then "Proceed". Same Wi-Fi needed.\n');
  if (ips.length) { try { require('qrcode-terminal').generate(phone, { small: true }); } catch (e) { } }
  if (!process.env.NO_OPEN && process.platform === 'win32') require('child_process').exec(`start "" "http://localhost:${lp}/laptop/desk/"`);
})().catch((e) => { console.error(e); process.exit(1); });

