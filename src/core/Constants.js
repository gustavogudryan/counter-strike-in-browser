// Public-dir asset URL. Vite's `base` is '/' in dev and '/counter-strike-in-browser/' for GitHub Pages (vite.config.js),
// so every runtime-fetched file (models, audio, decal textures) must go through here instead of a hard-coded '/models/...'.
export const BASE_URL = import.meta.env.BASE_URL;
export const asset = (path) => BASE_URL + path.replace(/^\/+/, '');

// default: Arena, a flat crate square (tools/build_arena_map.py, 4 MB); ?map=dust2 the original A-site slice (tools/build_map.py)
const MAP_FILES = { arena: 'models/dm_arena.webp.glb', dust2: 'models/dust2_a.webp.glb' };
export const MAP_KEY = 'cs2.map';
export const MAP_LABELS = { arena: 'Arena (leve)', dust2: 'Dust II A' };
const mapParam = (() => { try { return new URLSearchParams(location.search).get('map') || localStorage.getItem(MAP_KEY); } catch { return null; } })();
export const MAP_NAME = MAP_FILES[mapParam] ? mapParam : (/[?&]mode=round/.test(globalThis.location?.search ?? '') ? 'dust2' : 'arena');
export const ASSETS = {
  MAP: asset(MAP_FILES[MAP_NAME]),
};

/**
 * Graphics quality preset, chosen on the start screen (localStorage['cs2.quality']) or ?quality=high|medium|low|potato.
 * Read once at start-up (changing it reloads the page). What each level drops, cheapest first: the sun shafts and GTAO
 * (a second geometry pass + a 10-sample AO at 3/4 res), then the whole post chain (HDR MSAA target, bloom, grade), then
 * the shadow map resolution, then shadows and MSAA altogether; the adaptive render scale range moves down with it.
 */
export const QUALITY_KEY = 'cs2.quality';
const QUALITY_PRESETS = {
  high:   { label: 'Alto',   post: true,  ao: true,  shafts: true,  msaa: 4, antialias: true,  shadow: 4096, scale: [1.0, 1.4, 1.25], dust: 1000 },
  medium: { label: 'Médio',  post: true,  ao: false, shafts: false, msaa: 2, antialias: true,  shadow: 2048, scale: [0.75, 1.0, 1.0], dust: 500 },
  low:    { label: 'Baixo',  post: false, ao: false, shafts: false, msaa: 0, antialias: true,  shadow: 1024, scale: [0.6, 0.85, 0.75], dust: 200 },
  potato: { label: 'Mínimo', post: false, ao: false, shafts: false, msaa: 0, antialias: false, shadow: 0,    scale: [0.5, 0.7, 0.6], dust: 0 },
};
function pickQuality() {
  let q = null;
  try { q = new URLSearchParams(location.search).get('quality') || localStorage.getItem(QUALITY_KEY); } catch { /* no window / storage */ }
  return QUALITY_PRESETS[q] ? q : 'medium';
}
export const QUALITY_NAMES = Object.fromEntries(Object.entries(QUALITY_PRESETS).map(([k, v]) => [k, v.label]));
export const QUALITY = { name: pickQuality() }; Object.assign(QUALITY, QUALITY_PRESETS[QUALITY.name]);

export const RENDER = {
  // adaptive render scale (RenderScale), independent of devicePixelRatio (a 1080p desktop at DPR 1 sat pinned at 1.0 with a 5 ms GPU frame):
  // starts at START, steps down one level when the GPU frame > 13 ms, up one when < 9 ms for 3 s. ?scale=1.5 pins it.
  // Headless 1080p GPU frame: 6.2 ms @1.0, 7.2 @1.25, 9.0 @1.4, 10.3-16.8 @1.5 (bimodal) => capped at 1.4
  MAX_PIXEL_RATIO: QUALITY.scale[1],
  START_PIXEL_RATIO: QUALITY.scale[2],
  MIN_PIXEL_RATIO: QUALITY.scale[0],
  SHADOW_MAP: QUALITY.shadow || 1024,
  SHADOW_EXTENT: 50, // half-size of the ortho shadow frustum (m); follows the player, texel-snapped (Sky.follow). 100 m / 4096 = 2.4 cm texels; the ground footprint along the sun azimuth is /sin(elev) => long doors from site still covered
  SHADOW_DEPTH_RANGE: 220, // shadow camera far - near (Sky.js: 40..260 m); ShadowFilter scales its receiver-plane slope clamp by EXTENT/RANGE
  SHADOW_RADIUS: 1.8, // PCF kernel (texels): 1.4 left crate/stair shadow edges stair-stepped at 1080p; 1.8 softens without acne (normalBias unchanged)
  FOV: 74,     // vertical. CS2 "fov 90" is 4:3-horizontal => 106° horizontal / 73.7° vertical at 16:9
  VM_FOV: 66,  // viewmodel camera FOV (vertical). Wider than CS2's viewmodel_fov 68 (4:3-horizontal => 54° vertical) so both hands + the mag stay in frame; ViewModel.worldPos re-projects the muzzle for the main FOV
  EXPOSURE: 1.06,
};

export const SUN = {
  // direction the light comes FROM (unit-ish). Late-afternoon sun from the ESE (+X, +Z): ~39° elevation,
  // so the east wall and the site crates throw long shadows raking NW across the plant zone.
  DIR: [0.78, 0.80, 0.62],
  COLOR: 0xffe6c8,          // warm afternoon sun (~4800 K). Was 0xffdcb0 (chroma 0.31): it pushed every lit surface orange — sunlit ground measured chroma 0.48 vs 0.03 in CS2 frames
  INTENSITY: 5.6,           // lit plaster lands at ~linear 1.5-2.5 => 235-245 sRGB under ACES, not clipped
  SKY_COLOR: 0x8aa6cf,      // cool blue-grey sky bounce: shadows read blue against the warm sun
  GROUND_COLOR: 0x807868,   // neutral-tan bounce (was warm 0x8c7657): shadows go neutral-cool, not orange; low so shadow floors keep their texture
  HEMI_INTENSITY: 0.50,     // sun:fill ~8:1 (sun 5.6) => hard contrast; before: 3.3 vs 0.5 => everything mid-tone
  ENV_INTENSITY: 0.40,
  FOG_COLOR: 0xe4d6bc,      // legacy/unused: the fog colour is derived from the sky dome's horizon (Sky.fogColor), cooled slightly so far hills read as a pale silhouette
  FOG_DENSITY: 0.0105,      // FogExp2: 9 % at 30 m, 34 % at 60 m, 67 % at 100 m, 92 % at 150 m => far rooftops lift toward the haze (aerial perspective). Was 0.0062 with a fog colour ≈ the plaster albedo: invisible
  FOG_DESAT: 0.5,           // grade: extra depth-driven desaturation reached at ~150 m (PostFX), on top of the fog's own colour pull; the sky is excluded

};

// CS2 movement in units/s, scaled to this player: the CS hull is 72u tall and ours is 1.8 m, so 1u = 2.5 cm here (the
// nominal 1.905 cm made a 1.8 m player move ~30 % slower than CS feels relative to its own body and the map).
export const U_MOVE = 0.025;
export const PLAYER = {
  EYE_HEIGHT: 1.62,        // 64u stand eye ≈ 1.22? CS2 eye 64u=1.22m is low for 1.8m capsule; we use a taller, more natural 1.62
  CROUCH_EYE: 1.08,
  RADIUS: 0.33,
  HEIGHT: 1.8,
  CROUCH_HEIGHT: 1.25,
  SPEED: { knife: 250 * U_MOVE, ak47: 215 * U_MOVE, awp: 200 * U_MOVE },   // 250u / 215u / 200u per second
  WALK_MULT: 0.52,
  CROUCH_MULT: 0.34,
  GROUND_ACCEL: 10.0,      // Quake-style accelerate (per second, scaled by wishspeed)
  GROUND_FRICTION: 6.5,
  AIR_ACCEL: 1.2,
  JUMP_SPEED: 5.75,        // ≈ 57u jump height
  GRAVITY: 15.24,          // 800 u/s²
  STRIDE: 2.2,             // metres between footsteps at run speed
  MAX_HP: 100,
};
