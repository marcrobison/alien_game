export const Input = {
  keys: new Set(),
  pressed: new Set(),
  mouse: [false, false, false],
  mousePressed: [false, false, false],
  mouseReleased: [false, false, false],
  dx: 0, dy: 0, wheel: 0,
  locked: false,
  canvas: null,

  init(canvas) {
    this.canvas = canvas;
    addEventListener('keydown', (e) => {
      if (['Space', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Tab'].includes(e.code)) e.preventDefault();
      if (!this.keys.has(e.code)) this.pressed.add(e.code);
      this.keys.add(e.code);
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => { this.keys.clear(); this.mouse = [false, false, false]; });
    canvas.addEventListener('mousedown', (e) => {
      this.mouse[e.button] = true; this.mousePressed[e.button] = true;
    });
    addEventListener('mouseup', (e) => { this.mouse[e.button] = false; this.mouseReleased[e.button] = true; });
    addEventListener('mousemove', (e) => {
      // With pointer lock: raw movement. Without (e.g. lock refused): drag to look.
      if (this.locked || this.mouse[0] || this.mouse[2]) { this.dx += e.movementX || 0; this.dy += e.movementY || 0; }
    });
    addEventListener('wheel', (e) => { this.wheel += Math.sign(e.deltaY); }, { passive: true });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    document.addEventListener('pointerlockchange', () => { this.locked = document.pointerLockElement === canvas; });
  },
  // ?nolock (automated playtests in an editor's preview pane): never grab the mouse, so the person
  // at the computer keeps their cursor; the game then never pauses on losing it, and drag looks around
  noLock: new URLSearchParams(location.search).has('nolock'),
  lock() { if (this.noLock) return; try { const p = this.canvas.requestPointerLock(); if (p && p.catch) p.catch(() => {}); } catch (e) {} },
  down(c) { return this.keys.has(c); },
  hit(c) { return this.pressed.has(c); },
  endFrame() {
    this.pressed.clear();
    this.mousePressed = [false, false, false];
    this.mouseReleased = [false, false, false];
    this.dx = this.dy = 0; this.wheel = 0;
  },
};
