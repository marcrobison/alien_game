// Difficulty presets, picked with the slider on the title screen (remembered between visits).
//   hp:    robot and boss health      dmg:   damage robots deal to you
//   count: robots per wave            ult:   how fast the ultimate meter fills
export const DIFFS = [
  { key: 'easy', name: 'EASY', hp: 0.7, dmg: 0.6, count: 0.75, ult: 1.4, blurb: 'Tougher kid, softer robots, ultimates charge fast.' },
  { key: 'normal', name: 'NORMAL', hp: 1, dmg: 1, count: 1, ult: 1, blurb: 'The intended fight.' },
  { key: 'hard', name: 'HARD', hp: 1.35, dmg: 1.35, count: 1.25, ult: 0.85, blurb: 'More robots that hit harder and last longer.' },
  { key: 'insane', name: 'INSANE', hp: 1.8, dmg: 1.75, count: 1.5, ult: 0.7, blurb: 'Swarms, brutal bosses. Save your ultimate.' },
];

const STORE = 'hourglass.difficulty';
export function loadDifficulty() {
  let i = 1;
  try { const s = localStorage.getItem(STORE); if (s !== null) i = Math.max(0, Math.min(DIFFS.length - 1, parseInt(s, 10) || 0)); } catch (e) { /* private mode */ }
  return i;
}
export function saveDifficulty(i) {
  try { localStorage.setItem(STORE, String(i)); } catch (e) { /* private mode */ }
}
