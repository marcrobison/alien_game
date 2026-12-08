#!/usr/bin/env python3
"""Dev server for the game.

Serves the project folder like `python3 -m http.server`, with two additions:
  * every response is sent with `Cache-Control: no-store`, so edited ES modules are never
    served stale from the browser cache;
  * `PUT /captures/<name>.gif` from the page's ?capture tool writes the recorded cutscene GIF
    into ./captures (git-ignored), so no browser download is needed.

Listens on 127.0.0.1 only. Usage: python3 tools/devserver.py [port]   (default 8173)
"""
import http.server
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CAPTURES = os.path.join(ROOT, 'captures')
CAPTURE_PATH = re.compile(r'^/captures/([a-z0-9-]{1,64}\.gif)$')
MAX_BYTES = 20 * 1024 * 1024
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8173
ORIGINS = {f'http://localhost:{PORT}', f'http://127.0.0.1:{PORT}'}


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()

    def do_PUT(self):
        match = CAPTURE_PATH.match(self.path)
        origin = self.headers.get('Origin')
        size = int(self.headers.get('Content-Length') or 0)
        if not match or (origin and origin not in ORIGINS) or not 0 < size <= MAX_BYTES:
            self.send_error(400, 'expected PUT /captures/<name>.gif from this page')
            return
        os.makedirs(CAPTURES, exist_ok=True)
        data = self.rfile.read(size)
        with open(os.path.join(CAPTURES, match.group(1)), 'wb') as f:
            f.write(data)
        self.send_response(201)
        self.end_headers()


if __name__ == '__main__':
    print(f'Serving {ROOT} on http://localhost:{PORT}', flush=True)
    http.server.ThreadingHTTPServer(('127.0.0.1', PORT), Handler).serve_forever()
