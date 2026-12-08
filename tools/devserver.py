#!/usr/bin/env python3
"""Dev server for the game.

Serves the project folder like `python3 -m http.server`, with three additions:
  * every response is sent with `Cache-Control: no-store`, so edited ES modules are never
    served stale from the browser cache;
  * `PUT /captures/<name>.gif` from the page's ?capture tool writes the recorded GIF into
    ./captures (git-ignored), so no browser download is needed (loopback clients only);
  * `/ws` is a WebSocket relay for multiplayer: a player hosts a room and gets a four-letter
    code, up to three friends join with it, and the server passes the game's messages between
    them. The game itself runs in the browsers (the host's simulates the robots).

Usage: python3 tools/devserver.py [port] [--host ADDR]
  default 127.0.0.1:8173 (this machine only). To let friends join, listen on every interface
  with `--host 0.0.0.0` and have them open http://<your address>:8173 (open the port in your
  firewall / forward it on your router for play over the internet).
"""
import argparse
import base64
import hashlib
import http.server
import json
import os
import queue
import random
import re
import socket
import struct
import threading
from urllib.parse import urlsplit

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CAPTURES = os.path.join(ROOT, 'captures')
CAPTURE_PATH = re.compile(r'^/captures/([a-z0-9-]{1,64}\.gif)$')
MAX_BYTES = 20 * 1024 * 1024

WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
MAX_FRAME = 1 << 20          # largest message a client may send
MAX_QUEUE = 4000             # messages waiting for a slow client before it is dropped
MAX_PLAYERS = 4
CODE_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'  # no I / O: they read as 1 / 0
MODES = ('coop', 'versus')

ROOMS = {}                   # code -> Room
ROOMS_LOCK = threading.Lock()


def log(*a):
    print(*a, flush=True)


# ------------------------------------------------------------------ websocket plumbing
def ws_frame(text):
    """One unmasked, unfragmented text frame (server -> client)."""
    data = text.encode('utf-8')
    n = len(data)
    if n < 126:
        head = struct.pack('!BB', 0x81, n)
    elif n < 65536:
        head = struct.pack('!BBH', 0x81, 126, n)
    else:
        head = struct.pack('!BBQ', 0x81, 127, n)
    return head + data


def read_exact(f, n):
    data = f.read(n)
    if data is None or len(data) < n:
        raise ConnectionError('closed')
    return data


def read_frame(f):
    """Returns (opcode, fin, payload). Client frames must be masked (RFC 6455 5.1)."""
    b0, b1 = read_exact(f, 2)
    fin, op, masked, n = b0 & 0x80, b0 & 0x0F, b1 & 0x80, b1 & 0x7F
    if n == 126:
        n = struct.unpack('!H', read_exact(f, 2))[0]
    elif n == 127:
        n = struct.unpack('!Q', read_exact(f, 8))[0]
    if not masked or n > MAX_FRAME:
        raise ConnectionError('bad frame')
    mask = read_exact(f, 4)
    data = read_exact(f, n)
    if n:
        # XOR the whole payload with the repeated 4-byte mask in one big-integer operation
        m = (mask * (n // 4 + 1))[:n]
        data = (int.from_bytes(data, 'big') ^ int.from_bytes(m, 'big')).to_bytes(n, 'big')
    return op, bool(fin), data


class Client:
    """One connected browser. Sends go through a queue and a writer thread, so a slow
    client can't stall the threads relaying for everybody else."""

    def __init__(self, sock, addr):
        self.sock = sock
        self.addr = addr
        self.q = queue.Queue(MAX_QUEUE)
        self.alive = True
        self.room = None
        self.id = -1
        self.name = ''
        threading.Thread(target=self._writer, daemon=True).start()

    def send(self, obj):
        self.send_raw(ws_frame(json.dumps(obj, separators=(',', ':'))))

    def send_raw(self, frame):
        if not self.alive:
            return
        try:
            self.q.put_nowait(frame)
        except queue.Full:
            log(f'[ws] {self.addr} is not keeping up; dropping it')
            self.kill()

    def _writer(self):
        while True:
            frame = self.q.get()
            if frame is None or not self.alive:
                return
            try:
                self.sock.sendall(frame)
            except OSError:
                self.kill()
                return

    def kill(self):
        if not self.alive:
            return
        self.alive = False
        try:
            self.q.put_nowait(None)
        except queue.Full:
            pass
        try:
            self.sock.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass


# ------------------------------------------------------------------ rooms
class Room:
    def __init__(self, code, mode, host):
        self.code = code
        self.mode = mode
        self.host = host
        self.players = {}        # id -> Client
        self.started = False

    def roster(self):
        return [{'id': c.id, 'name': c.name} for c in sorted(self.players.values(), key=lambda c: c.id)]

    def info(self, you):
        return {'t': 'room', 'room': self.code, 'mode': self.mode, 'you': you.id, 'host': self.host.id,
                'players': self.roster(), 'started': self.started}

    def broadcast(self, obj, skip=None):
        frame = ws_frame(json.dumps(obj, separators=(',', ':')))
        for c in list(self.players.values()):
            if c is not skip:
                c.send_raw(frame)


def clean_name(name, slot):
    name = ''.join(ch for ch in str(name or '') if ch.isprintable()).strip()[:16]
    return name or f'Player {slot + 1}'


def new_code():
    for _ in range(1000):
        code = ''.join(random.choice(CODE_LETTERS) for _ in range(4))
        if code not in ROOMS:
            return code
    raise RuntimeError('no free room codes')


def join_room(c, room, name):
    free = [i for i in range(MAX_PLAYERS) if i not in room.players]
    c.id = free[0]
    c.name = clean_name(name, c.id)
    c.room = room
    room.players[c.id] = c


def leave_room(c):
    with ROOMS_LOCK:
        room = c.room
        if not room:
            return
        c.room = None
        room.players.pop(c.id, None)
        if c is room.host:
            # the host runs the robots and the rules: without it the game can't go on
            ROOMS.pop(room.code, None)
            for o in list(room.players.values()):
                o.room = None
            room.broadcast({'t': 'closed', 'why': 'The host left the game.'})
            room.players.clear()
            log(f'[ws] room {room.code} closed')
        else:
            room.broadcast({'t': 'left', 'id': c.id, 'players': room.roster()})
            log(f'[ws] {c.name} left room {room.code}')


def on_message(c, m):
    t = m.get('t')
    if t == 'to':
        # the hot path: pass a game message on, stamped with who sent it
        room = c.room
        if not room or not room.started:
            return
        out = ws_frame(json.dumps({'t': 'm', 'from': c.id, 'd': m.get('d')}, separators=(',', ':')))
        to = m.get('to')
        if to == 'all':
            for o in list(room.players.values()):
                if o is not c:
                    o.send_raw(out)
        else:
            o = room.host if to == 'host' else room.players.get(to) if isinstance(to, int) else None
            if o and o is not c:
                o.send_raw(out)
        return
    with ROOMS_LOCK:
        if t == 'host':
            if c.room:
                return c.send({'t': 'err', 'msg': 'You are already in a room.'})
            mode = m.get('mode') if m.get('mode') in MODES else 'coop'
            room = Room(new_code(), mode, c)
            ROOMS[room.code] = room
            join_room(c, room, m.get('name'))
            c.send(room.info(c))
            log(f'[ws] {c.name} hosts {mode} room {room.code}')
        elif t == 'join':
            if c.room:
                return c.send({'t': 'err', 'msg': 'You are already in a room.'})
            code = str(m.get('room') or '').strip().upper()
            room = ROOMS.get(code)
            if not room:
                return c.send({'t': 'err', 'msg': f'No game with the code {code or "(blank)"}.'})
            if room.started:
                return c.send({'t': 'err', 'msg': 'That game has already started.'})
            if len(room.players) >= MAX_PLAYERS:
                return c.send({'t': 'err', 'msg': 'That game is full (4 players).'})
            join_room(c, room, m.get('name'))
            c.send(room.info(c))
            room.broadcast({'t': 'players', 'players': room.roster()}, skip=c)
            log(f'[ws] {c.name} joined room {room.code}')
        elif t == 'start':
            room = c.room
            if not room or room.host is not c or room.started:
                return
            room.started = True
            opts = m.get('opts') if isinstance(m.get('opts'), dict) else {}
            room.broadcast({'t': 'start', 'mode': room.mode, 'host': c.id, 'players': room.roster(), 'opts': opts})
            log(f'[ws] room {room.code} started with {len(room.players)} player(s)')


# ------------------------------------------------------------------ http
class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()

    def log_message(self, fmt, *args):
        if self.path != '/ws':
            super().log_message(fmt, *args)

    def do_GET(self):
        if self.path == '/ws':
            return self.websocket()
        super().do_GET()

    def do_PUT(self):
        match = CAPTURE_PATH.match(self.path)
        origin = self.headers.get('Origin')
        size = int(self.headers.get('Content-Length') or 0)
        local = self.client_address[0] in ('127.0.0.1', '::1')
        if not local or not match or (origin and origin not in ORIGINS) or not 0 < size <= MAX_BYTES:
            self.send_error(400, 'expected PUT /captures/<name>.gif from this page')
            return
        os.makedirs(CAPTURES, exist_ok=True)
        data = self.rfile.read(size)
        with open(os.path.join(CAPTURES, match.group(1)), 'wb') as f:
            f.write(data)
        self.send_response(201)
        self.end_headers()

    def websocket(self):
        h = self.headers
        key = h.get('Sec-WebSocket-Key')
        origin = h.get('Origin')
        # only pages served by this server may connect (stops other websites using it)
        same_origin = origin and urlsplit(origin).netloc == h.get('Host')
        if (h.get('Upgrade', '').lower() != 'websocket' or 'upgrade' not in h.get('Connection', '').lower()
                or not key or h.get('Sec-WebSocket-Version') != '13' or not same_origin):
            self.send_error(400, 'expected a WebSocket upgrade from this page')
            return
        accept = base64.b64encode(hashlib.sha1((key + WS_GUID).encode()).digest()).decode()
        self.wfile.write(('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n'
                          f'Sec-WebSocket-Accept: {accept}\r\n\r\n').encode())
        self.wfile.flush()
        self.close_connection = True
        self.connection.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        c = Client(self.connection, f'{self.client_address[0]}:{self.client_address[1]}')
        parts = []
        try:
            while c.alive:
                op, fin, data = read_frame(self.rfile)
                if op == 0x8:                          # close
                    c.send_raw(b'\x88\x00')
                    break
                if op == 0x9:                          # ping -> pong
                    if len(data) < 126:
                        c.send_raw(struct.pack('!BB', 0x8A, len(data)) + data)
                    continue
                if op == 0xA:
                    continue
                if op in (0x1, 0x0):                   # text (or its continuation)
                    parts.append(data)
                    if sum(map(len, parts)) > MAX_FRAME:
                        break
                    if not fin:
                        continue
                    text = b''.join(parts).decode('utf-8', 'replace')
                    parts = []
                    try:
                        m = json.loads(text)
                    except ValueError:
                        continue
                    if isinstance(m, dict):
                        on_message(c, m)
                else:                                  # binary: not part of the protocol
                    break
        except (ConnectionError, OSError, ValueError):
            pass
        finally:
            leave_room(c)
            c.kill()


if __name__ == '__main__':
    ap = argparse.ArgumentParser(description='Serve the game (and its multiplayer relay).')
    ap.add_argument('port', nargs='?', type=int, default=8173)
    ap.add_argument('--host', default='127.0.0.1', help='address to listen on (0.0.0.0 = every interface)')
    args = ap.parse_args()
    PORT = args.port
    ORIGINS = {f'http://localhost:{PORT}', f'http://127.0.0.1:{PORT}'}
    print(f'Serving {ROOT} on http://{"localhost" if args.host in ("127.0.0.1", "0.0.0.0") else args.host}:{PORT}', flush=True)
    if args.host == '0.0.0.0':
        print('Listening on every interface: friends join at http://<this machine\'s address>:%d' % PORT, flush=True)
    http.server.ThreadingHTTPServer((args.host, PORT), Handler).serve_forever()
