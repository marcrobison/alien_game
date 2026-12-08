// WebSocket link to the dev server's relay (tools/devserver.py, /ws). The server only routes
// messages between the players of a room; everything else happens in the browsers.
//
// client -> server: host {mode,name} · join {room,name} · start {opts} (host only) · to {to,d}
// server -> client: room {room,mode,you,host,players} · players {players} · start {mode,host,players,opts}
//                   m {from,d} · left {id,players} · closed {why} · err {msg}
export const Net = {
  ws: null,
  id: -1,          // this player's id in the room (0-3; also their slot)
  hostId: -1,
  room: null,
  mode: null,      // 'coop' | 'versus'
  players: [],     // [{id, name}]
  on: {},          // handlers by server message type: room, players, start, m, left, closed, err, drop

  get isHost() { return this.id >= 0 && this.id === this.hostId; },
  get open() { return this.ws?.readyState === 1; },

  connect() {
    if (this.open) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
      this.ws = ws;
      ws.onopen = () => {
        // a heartbeat, so home routers and proxies don't drop a quiet connection (in the lobby)
        this.beat = setInterval(() => this.send({ t: 'ping' }), 15000);
        resolve();
      };
      ws.onerror = () => reject(new Error('Could not reach the game server. Is tools/devserver.py running?'));
      ws.onclose = (ev) => {
        clearInterval(this.beat);
        if (this.ws !== ws) return;
        console.warn(`[net] connection closed (code ${ev.code}${ev.reason ? `: ${ev.reason}` : ''})`);
        this.ws = null;
        const was = this.room;
        this.room = null;
        if (was) this.on.drop?.();
      };
      ws.onmessage = (ev) => {
        let m;
        try { m = JSON.parse(ev.data); } catch { return; }
        this.recv(m);
      };
    });
  },

  recv(m) {
    switch (m.t) {
      case 'room':
        this.room = m.room; this.mode = m.mode; this.id = m.you; this.hostId = m.host; this.players = m.players;
        break;
      case 'players': case 'left': this.players = m.players; break;
      case 'start': this.players = m.players; this.hostId = m.host; this.mode = m.mode; break;
      case 'closed': this.room = null; break;
    }
    this.on[m.t]?.(m);
  },

  send(o) { if (this.open) this.ws.send(JSON.stringify(o)); },
  // a game message to 'all' (everyone else), 'host', or one player's id
  to(target, d) { this.send({ t: 'to', to: target, d }); },
  nameOf(id) { return this.players.find((p) => p.id === id)?.name ?? `Player ${id + 1}`; },
};
