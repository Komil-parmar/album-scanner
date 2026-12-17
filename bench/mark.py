"""Mark the true corners of the photo in each test shot. Saves bench/truth.json.
Run mark.bat (or: python mark.py) and use the page that opens."""
import json, os, sys, threading, webbrowser, mimetypes
from bench_files import unpack_zips, list_photos, photo_path, app_corners
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from urllib.parse import unquote

HERE = os.path.dirname(os.path.abspath(__file__))
PHOTOS = os.environ.get('BENCH_PHOTOS') or os.path.join(HERE, 'photos')
TRUTH = os.environ.get('BENCH_TRUTH') or os.path.join(HERE, 'truth.json')

def load():
    try:
        return json.load(open(TRUTH))
    except Exception:
        return {}

class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def send(self, code, body, ctype='application/json'):
        b = body if isinstance(body, bytes) else json.dumps(body).encode()
        self.send_response(code); self.send_header('content-type', ctype); self.send_header('cache-control', 'no-store')
        self.send_header('content-length', str(len(b))); self.end_headers(); self.wfile.write(b)
    def do_GET(self):
        p = unquote(self.path.split('?')[0])
        if p == '/':
            return self.send(200, open(os.path.join(HERE, 'mark.html'), 'rb').read(), 'text/html; charset=utf-8')
        if p == '/api/state':
            unpack_zips(PHOTOS)
            return self.send(200, {'files': list_photos(PHOTOS), 'truth': load(), 'app': app_corners(PHOTOS)})
        if p.startswith('/photo/'):
            f = photo_path(PHOTOS, p[7:])
            if not f:
                return self.send(404, b'missing', 'text/plain')
            return self.send(200, open(f, 'rb').read(), mimetypes.guess_type(f)[0] or 'image/jpeg')
        self.send(404, b'not found', 'text/plain')
    def do_POST(self):
        if self.path != '/api/mark':
            return self.send(404, b'not found', 'text/plain')
        d = json.loads(self.rfile.read(int(self.headers.get('content-length', 0))))
        t = load()
        name = d['name']
        if not photo_path(PHOTOS, name):
            return self.send(400, b'unknown photo', 'text/plain')
        if d.get('corners') is None:
            t.pop(name, None)
        else:
            t[name] = d['corners']
        tmp = TRUTH + '.tmp'
        json.dump(t, open(tmp, 'w'), indent=1)
        os.replace(tmp, TRUTH)
        self.send(200, {'ok': True, 'count': len(t)})

if __name__ == '__main__':
    os.makedirs(PHOTOS, exist_ok=True)
    unpack_zips(PHOTOS)
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
    srv = None
    for p in range(port, port + 20):
        try:
            srv = ThreadingHTTPServer(('127.0.0.1', p), H); port = p; break
        except OSError:
            continue
    url = f'http://localhost:{port}/'
    print(f'Corner marking tool: {url}\nPhotos: {PHOTOS}\nSaving to: {TRUTH}\nClose this window when you are done.')
    if not os.environ.get('NO_OPEN'): threading.Timer(0.6, lambda: webbrowser.open(url)).start()
    srv.serve_forever()
