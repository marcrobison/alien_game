// Shared game state. Modules read each other through this object at runtime.
export const G = {
  scene: null,
  camera: null,
  renderer: null,
  world: null,
  fx: null,
  audio: null,
  player: null,
  enemies: null,
  proj: null,
  watch: null,
  hud: null,
  envMap: null,

  time: 0,
  timeScale: 1,      // global slow-mo (dial selection)
  projTimeScale: 1,  // enemy projectile slow-mo (Velocirazor's perception)
  running: false,
  paused: false,
  over: false,
  score: 0,
  diff: null,        // difficulty preset (see difficulty.js)
  ult: null,         // ultimate meter + ultimate cutscenes (ultimate.js)
  combo: null,       // hit-chain combo counter + score multiplier (combo.js)
  me: null,          // this machine's player (G.player briefly stands for another while a robot thinks)
  mp: null,          // multiplayer session (mp.js), null in single-player

  camYaw: Math.PI,
  camPitch: -0.22,
  shake: 0,
};
