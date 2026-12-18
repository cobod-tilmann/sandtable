// Determinism helpers for lockstep multiplayer: every device runs the same simulation from the same
// commands, so the sim must give bit-identical results on every browser engine.
// - Math.random is replaced by a seeded generator whose state lives in the game state (saved with it).
// - Math.hypot / sin / cos / exp / pow may differ in the last bit between engines (iPhone = JavaScriptCore,
//   Android/desktop Chrome = V8). +, −, ×, ÷ and Math.sqrt are exact IEEE operations, so distances use sqrt.
// Rendering and UI code may keep using Math.random and friends; only state-changing code must use these.

// distance (drop-in for Math.hypot with two arguments)
export const hyp = (dx, dy) => Math.sqrt(dx * dx + dy * dy);

// seeded random number in [0, 1) (mulberry32); the generator state is state.rng (an unsigned 32-bit int)
export function rand(state) {
  let t = (state.rng = (state.rng + 0x6D2B79F5) >>> 0);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
export const rngSeed = seed => (Math.imul((seed ?? 0x5A17) ^ 0x9E3779B9, 2654435761) >>> 0) || 1;

// 16 unit vectors (cos, sin of k·22.5°) as literals, for code that needs a direction without trig
export const DIRS16 = [
  [1, 0], [0.9238795325112867, 0.3826834323650898], [0.7071067811865476, 0.7071067811865476], [0.3826834323650898, 0.9238795325112867],
  [0, 1], [-0.3826834323650898, 0.9238795325112867], [-0.7071067811865476, 0.7071067811865476], [-0.9238795325112867, 0.3826834323650898],
  [-1, 0], [-0.9238795325112867, -0.3826834323650898], [-0.7071067811865476, -0.7071067811865476], [-0.3826834323650898, -0.9238795325112867],
  [0, -1], [0.3826834323650898, -0.9238795325112867], [0.7071067811865476, -0.7071067811865476], [0.9238795325112867, -0.3826834323650898],
];

// 32-bit FNV-1a of a string, as 8 hex digits
export function fnv(str) {
  let h = 0x811C9DC5;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16).padStart(8, '0');
}
