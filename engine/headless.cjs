// Headless REBUILD engine harness: real wasm, stub WebGL, DOM events, memory capture.
if (Number(process.versions.node.split('.')[0]) < 22) {
  console.error('Node >=22 is required (global WebSocket/fetch)');
  process.exit(1);
}
const crypto = require('node:crypto');
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const nativeFetch = globalThis.fetch;
const BIN_MAGIC = Buffer.from('RSB1');
const { parseRoom06 } = require('./room06.cjs');
const { computeHub } = require('./hub.cjs');
const { phaseFor, substageFor, substageRemaining, classifyMatch } = require('./matchstate.cjs');

const W = 1280, H = 720;
const store = new Map();
const log = (...a) => console.error(...a);

class Events {
  constructor(name) { this.name = name; this.map = new Map(); }
  addEventListener(type, fn, opts) { if (!this.map.has(type)) this.map.set(type, []); this.map.get(type).push({ fn, opts }); }
  removeEventListener(type, fn) { const a = this.map.get(type); if (a) this.map.set(type, a.filter(x => x.fn !== fn)); }
  dispatchEvent(ev) {
    ev.target ??= this; ev.currentTarget = this; ev.eventPhase = 2;
    const a = this.map.get(ev.type) || [];
    for (const { fn } of [...a]) { try { fn.call(this, ev); } catch (e) { console.error('event handler', ev.type, e); } }
    const on = this['on' + ev.type]; if (typeof on === 'function') { try { on.call(this, ev); } catch (e) { console.error('on' + ev.type, e); } }
    return !ev.defaultPrevented;
  }
}

function ev(type, props = {}) {
  return { type, bubbles: true, cancelable: true, defaultPrevented: false, isTrusted: true,
    preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, stopImmediatePropagation() {}, ...props };
}

const constants = {
  VERSION: 0x1F02, SHADING_LANGUAGE_VERSION: 0x8B8C, VENDOR: 0x1F00, RENDERER: 0x1F01,
  MAX_TEXTURE_SIZE: 0x0D33, MAX_VERTEX_ATTRIBS: 0x8869, MAX_TEXTURE_IMAGE_UNITS: 0x8872,
  MAX_VERTEX_TEXTURE_IMAGE_UNITS: 0x8B4C, MAX_COMBINED_TEXTURE_IMAGE_UNITS: 0x8B4D,
  MAX_VERTEX_UNIFORM_VECTORS: 0x8DFB, MAX_FRAGMENT_UNIFORM_VECTORS: 0x8DFD, MAX_VARYING_VECTORS: 0x8DFC,
  MAX_RENDERBUFFER_SIZE: 0x84E8, MAX_VIEWPORT_DIMS: 0x0D3A, MAX_SAMPLES: 0x8D57,
  MAX_COLOR_ATTACHMENTS: 0x8CDF, MAX_DRAW_BUFFERS: 0x8824, MAX_UNIFORM_BUFFER_BINDINGS: 0x8A2F,
  MAX_UNIFORM_BLOCK_SIZE: 0x8A30, MAX_ELEMENT_INDEX: 0x8D6B, MAX_3D_TEXTURE_SIZE: 0x8073,
  MAX_ARRAY_TEXTURE_LAYERS: 0x88FF, MAX_CUBE_MAP_TEXTURE_SIZE: 0x851C, MAX_TEXTURE_MAX_ANISOTROPY_EXT: 0x84FF,
  VIEWPORT: 0x0BA2, SCISSOR_BOX: 0x0C10, COLOR_CLEAR_VALUE: 0x0C22, ALIASED_LINE_WIDTH_RANGE: 0x846E,
  ALIASED_POINT_SIZE_RANGE: 0x846D, FRAMEBUFFER_COMPLETE: 0x8CD5, NO_ERROR: 0,
  TEXTURE0: 0x84C0, ARRAY_BUFFER: 0x8892, ELEMENT_ARRAY_BUFFER: 0x8893,
  VERTEX_SHADER: 0x8B31, FRAGMENT_SHADER: 0x8B30, COMPILE_STATUS: 0x8B81, LINK_STATUS: 0x8B82,
  ACTIVE_UNIFORMS: 0x8B86, ACTIVE_ATTRIBUTES: 0x8B89, UNIFORM_TYPE: 0x8A37, UNIFORM_SIZE: 0x8A38,
  UNIFORM_NAME_LENGTH: 0x8A39, UNIFORM_BLOCK_INDEX: 0x8A3A, UNIFORM_OFFSET: 0x8A3B,
  UNIFORM_ARRAY_STRIDE: 0x8A3C, UNIFORM_MATRIX_STRIDE: 0x8A3D, UNIFORM_IS_ROW_MAJOR: 0x8A3E,
  ATTRIB_TYPE: 0x8A21, ATTRIB_SIZE: 0x8A22, ATTRIB_NAME_LENGTH: 0x8A23, ATTRIB_LOCATION: 0x8A24,
  CURRENT_PROGRAM: 0x8B8D, DEPTH_BITS: 0x0D56, STENCIL_BITS: 0x0D57, SAMPLES: 0x80A9,
  FRAMEBUFFER_ATTACHMENT_OBJECT_TYPE: 0x8CD0, FRAMEBUFFER_ATTACHMENT_OBJECT_NAME: 0x8CD1,
  FRAMEBUFFER_ATTACHMENT_TEXTURE_LEVEL: 0x8CD2, FRAMEBUFFER_ATTACHMENT_TEXTURE_CUBE_MAP_FACE: 0x8CD3,
  FRAMEBUFFER_ATTACHMENT_COMPONENT_TYPE: 0x8211, FRAMEBUFFER_ATTACHMENT_COLOR_ENCODING: 0x8210,
  FRAMEBUFFER_ATTACHMENT_RED_SIZE: 0x8212, FRAMEBUFFER_ATTACHMENT_GREEN_SIZE: 0x8213,
  FRAMEBUFFER_ATTACHMENT_BLUE_SIZE: 0x8214, FRAMEBUFFER_ATTACHMENT_ALPHA_SIZE: 0x8215,
  FRAMEBUFFER_ATTACHMENT_DEPTH_SIZE: 0x8216, FRAMEBUFFER_ATTACHMENT_STENCIL_SIZE: 0x8217,
  RENDERBUFFER_WIDTH: 0x8D42, RENDERBUFFER_HEIGHT: 0x8D43, RENDERBUFFER_INTERNAL_FORMAT: 0x8D44,
  RENDERBUFFER_RED_SIZE: 0x8D50, RENDERBUFFER_GREEN_SIZE: 0x8D51, RENDERBUFFER_BLUE_SIZE: 0x8D52,
  RENDERBUFFER_ALPHA_SIZE: 0x8D53, RENDERBUFFER_DEPTH_SIZE: 0x8D54, RENDERBUFFER_STENCIL_SIZE: 0x8D55,
  RENDERBUFFER_SAMPLES: 0x8CAB, BUFFER_SIZE: 0x8764, BUFFER_USAGE: 0x8765,
  TEXTURE_WIDTH: 0x1000, TEXTURE_HEIGHT: 0x1001, TEXTURE_INTERNAL_FORMAT: 0x1003,
  TEXTURE_BINDING_2D: 0x8069, TEXTURE_BINDING_CUBE_MAP: 0x8514, UNPACK_ALIGNMENT: 0x0CF5,
  PACK_ALIGNMENT: 0x0D05, GPU_DISJOINT_EXT: 0x8FBB, TIMESTAMP_EXT: 0x8E28,
};

function makeGL() {
  const methods = {
    getParameter(p) {
      switch (p) {
        case 0x1F02: return 'WebGL 2.0 (headless-stub)';
        case 0x8B8C: return 'WebGL GLSL ES 3.00 (headless-stub)';
        case 0x1F00: case 0x1F01: return 'Headless';
        case 0x0D33: case 0x84E8: case 0x851C: return 16384;
        case 0x8869: return 16;
        case 0x8872: case 0x8B4C: return 16;
        case 0x8B4D: return 32;
        case 0x8DFB: case 0x8DFD: return 1024;
        case 0x8DFC: return 30;
        case 0x8D57: return 4;
        case 0x8CDF: case 0x8824: return 8;
        case 0x8A2F: return 24; case 0x8A30: return 65536; case 0x8D6B: return 4294967295;
        case 0x8073: case 0x88FF: return 2048; case 0x84FF: return 16;
        case 0x0BA2: case 0x0C10: return new Int32Array([0, 0, W, H]);
        case 0x0C22: return new Float32Array([0, 0, 0, 0]);
        case 0x846E: case 0x846D: return new Float32Array([1, 1]);
        case 0x0D3A: return new Int32Array([16384, 16384]);
        case 0x0D56: return 24; case 0x0D57: return 8; case 0x80A9: return 4;
        case 0x8B8D: return null; case 0x0CF5: case 0x0D05: return 4;
        default: return 0;
      }
    },
    getExtension() { return null; },
    getSupportedExtensions() { return []; },
    getContextAttributes() { return { alpha: false, antialias: true, depth: true, stencil: true, premultipliedAlpha: true, preserveDrawingBuffer: false, powerPreference: 'default', failIfMajorPerformanceCaveat: false, desynchronized: false }; },
    isContextLost() { return false; },
    getShaderParameter() { return true; },
    getProgramParameter(p) { return (p === 0x8B86 || p === 0x8B89) ? 0 : true; },
    getShaderInfoLog() { return ''; }, getProgramInfoLog() { return ''; },
    getShaderPrecisionFormat() { return { rangeMin: 127, rangeMax: 127, precision: 23 }; },
    getActiveUniform() { return { name: 'u', size: 1, type: 0x1406 }; },
    getActiveAttrib() { return { name: 'a', size: 1, type: 0x1406 }; },
    getUniformLocation() { return 0; }, getAttribLocation() { return 0; },
    getUniformBlockIndex() { return 0; }, getActiveUniformBlockParameter() { return 0; },
    getActiveUniformBlockName() { return ''; }, getActiveUniforms() { return []; },
    getError() { return 0; }, checkFramebufferStatus() { return 0x8CD5; },
    getRenderbufferParameter() { return 0; }, getFramebufferAttachmentParameter() { return 0; },
    getTexParameter() { return 0; }, getBufferParameter() { return 0; }, getVertexAttrib() { return 0; },
    getSamplerParameter() { return 0; }, getQueryParameter() { return 0; },
    getSyncParameter() { return 0x911A; }, clientWaitSync() { return 0x911A; }, fenceSync() { return {}; },
    getInternalformatParameter() { return new Int32Array([4]); }, getTransformFeedbackVarying() { return null; },
    createShader() { return {}; }, createProgram() { return {}; }, createBuffer() { return {}; },
    createTexture() { return {}; }, createFramebuffer() { return {}; }, createRenderbuffer() { return {}; },
    createVertexArray() { return {}; }, createQuery() { return {}; }, createSampler() { return {}; },
    createTransformFeedback() { return {}; },
    readPixels() {}, texImage2D() {}, texSubImage2D() {}, texStorage2D() {}, texStorage3D() {},
    getUniformIndices() { return [0]; },
  };
  const target = { canvas: null, drawingBufferWidth: W, drawingBufferHeight: H, isFakeGL: true };
  return new Proxy(target, {
    get(t, p) {
      if (p in t) return t[p];
      if (p in methods) return methods[p];
      if (typeof p === 'string' && /^[A-Z0-9_]+$/.test(p)) {
        if (p in constants) return constants[p];
        const v = 0x10000 + (p.length * 17 + [...p].reduce((a, c) => a + c.charCodeAt(0), 0) % 0x1000);
        constants[p] = v; return v;
      }
      return () => undefined;
    },
    set(t, p, v) { t[p] = v; return true; },
  });
}

function makeCanvas() {
  const c = new Events('canvas');
  const gl = makeGL();
  Object.assign(c, {
    width: W, height: H, clientWidth: W, clientHeight: H, id: 'canvas',
    style: { setProperty() {}, removeProperty() {}, cursor: '' },
    getContext(kind) { return kind === 'webgl2' ? gl : null; },
    focus() {}, blur() {}, setPointerCapture() {}, releasePointerCapture() {}, requestPointerLock() {},
    getBoundingClientRect() { return { left: 0, top: 0, width: W, height: H, right: W, bottom: H }; },
    toDataURL() { return 'data:image/png;base64,'; },
  });
  c.gl = gl;
  return c;
}

function makeEl(tag = 'div') {
  if (tag === 'canvas') return makeCanvas();
  const e = new Events(tag);
  Object.assign(e, {
    tagName: String(tag).toUpperCase(), style: {}, dataset: {}, children: [], value: '', textContent: '',
    appendChild(x) { this.children.push(x); return x; }, removeChild() {}, remove() {},
    focus() {}, blur() {}, click() {}, setAttribute() {}, getAttribute() { return null; },
    getBoundingClientRect() { return { left: 0, top: 0, width: 0, height: 0 }; },
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    querySelector() { return null; }, querySelectorAll() { return []; },
  });
  return e;
}

const canvas = makeCanvas();
globalThis.canvas = canvas;

const win = new Events('window');
Object.assign(win, {
  innerWidth: W, innerHeight: H, devicePixelRatio: 1, scrollX: 0, scrollY: 0, screenX: 0, screenY: 0,
  screen: { width: W, height: H, availWidth: W, availHeight: H, orientation: { type: 'landscape-primary', angle: 0 } },
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }),
  requestAnimationFrame: (cb) => setTimeout(() => cb(performance.now()), 16),
  cancelAnimationFrame: (id) => clearTimeout(id),
  localHistory: null,
});
globalThis.addEventListener = win.addEventListener.bind(win);
globalThis.removeEventListener = win.removeEventListener.bind(win);
globalThis.dispatchEvent = win.dispatchEvent.bind(win);
globalThis.window = globalThis;
globalThis.self = globalThis;
globalThis.document = Object.assign(new Events('document'), {
  currentScript: { src: 'https://rebuildsim.com/index.js' },
  documentElement: makeEl(), body: makeEl('body'), head: makeEl('head'),
  title: '', hidden: false, visibilityState: 'visible', fullscreenElement: null, fullscreenEnabled: false,
  pointerLockElement: null, activeElement: null,
  createElement: makeEl, getElementById(id) { return id === 'canvas' ? canvas : (id === 'loading' ? makeEl('loading') : null); },
  querySelector() { return null; }, exitFullscreen() { return Promise.resolve(); }, exitPointerLock() {}, hasFocus() { return true; },
});
globalThis.navigator = {
  userAgent: 'Mozilla/5.0 (X11; Linux x86_64) HeadlessNode/1.0', platform: 'Linux', language: 'en-US', languages: ['en-US'],
  maxTouchPoints: 0, webdriver: false, hardwareConcurrency: 8, getGamepads: () => [],
  userAgentData: { brands: [] }, mediaDevices: undefined, clipboard: undefined, serviceWorker: undefined,
  share: undefined, canShare: () => false, vibrate: () => true, keyboard: undefined,
  userActivation: { isActive: true, hasBeenActive: true },
};
// Virtual standard gamepad. The Emscripten GLFW layer polls
// navigator.getGamepads() every frame and forwards axes/buttons into wasm.
const pad = {
  id: 'Xbox 360 Controller (XInput STANDARD GAMEPAD)',
  index: 0, connected: true, mapping: 'standard',
  axes: [0, 0, 0, 0, 0, 0],
  buttons: Array.from({ length: 16 }, () => ({ pressed: false, value: 0, touched: false })),
  timestamp: 0,
};
globalThis.navigator.getGamepads = () => [pad, null, null, null];
globalThis.__pad = pad;

globalThis.location = {
  href: 'https://rebuildsim.com/', origin: 'https://rebuildsim.com', protocol: 'https:',
  host: 'rebuildsim.com', hostname: 'rebuildsim.com', port: '', pathname: '/', search: '', hash: '',
  assign() {}, replace() {}, reload() {},
};
globalThis.localStorage = { _m: store, getItem(k) { return this._m.has(k) ? this._m.get(k) : null; }, setItem(k, v) { this._m.set(k, String(v)); }, removeItem(k) { this._m.delete(k); }, clear() { this._m.clear(); } };
globalThis.sessionStorage = globalThis.localStorage;
globalThis.innerWidth = W; globalThis.innerHeight = H; globalThis.devicePixelRatio = 1;
globalThis.scrollX = 0; globalThis.scrollY = 0; globalThis.screenX = 0; globalThis.screenY = 0;
globalThis.matchMedia = win.matchMedia;
globalThis.requestAnimationFrame = win.requestAnimationFrame;
globalThis.cancelAnimationFrame = win.cancelAnimationFrame;
globalThis.history = { replaceState() {}, pushState() {}, state: null };
globalThis.Image = class { constructor() { this.width = 0; this.height = 0; } };
globalThis.createImageBitmap = async () => ({ width: 1, height: 1, close() {} });
globalThis.AudioContext = undefined; globalThis.webkitAudioContext = undefined;
globalThis.VideoEncoder = undefined; globalThis.VideoFrame = undefined; globalThis.AudioEncoder = undefined;
globalThis.Notification = undefined;
globalThis.rbTrack = (n, p) => { if (!String(n).startsWith('settings_snapshot')) log('TRACK', n, typeof p === 'string' ? p.slice(0,200) : JSON.stringify(p||{}).slice(0,200)); }; globalThis.rbUserProperty = () => {}; globalThis.rbLoaded = () => {};
globalThis.rbFieldsTaken = () => {}; globalThis.placeTextBoxes = (v) => log('PLACE BOXES', v); globalThis.placeFields = (v) => log('PLACE FIELDS', v); globalThis.placeLinks = () => {};
globalThis.rbFieldValue = () => {}; globalThis.rbTypedInto = () => false;
globalThis.rbActions = {};
globalThis.fetch = async (url) => String(url).includes('/rbq/') ? new Response('', { status: 204 }) : new Response(new Uint8Array(), { status: 200 });
globalThis.WebGLRenderingContext = class { static [Symbol.hasInstance]() { return false; } };
globalThis.WebGL2RenderingContext = class { static [Symbol.hasInstance](x) { return !!(x && x.isFakeGL); } };

// ---------------------------------------------------------------------------
// Engine: args, WebSocket tap, wasm boot, UI flow, state extraction, stdin API
// ---------------------------------------------------------------------------

const assetArg = process.argv.indexOf('--asset-dir');
const ASSET_DIR = (assetArg >= 0 ? process.argv[assetArg + 1] : '')
  || process.env.RB_ASSET_DIR || path.join(__dirname, 'cache');
const BUILD_FILE = path.join(ASSET_DIR, 'build.json');

let buildMeta = null;
try { buildMeta = JSON.parse(fs.readFileSync(BUILD_FILE, 'utf8')); } catch {}
const buildHash = buildMeta && buildMeta.build ? buildMeta.build : null;
// Newer builds add static notice text to the wasm data segment, shifting
// absolute data/BSS/heap addresses relative to b654373:
//   06f1ccc: +0x9d0
//   2fc795a: +0xc00 (static data +0xb70, BSS/heap +0xc00)
const BUILD_MEM_SHIFT = {
  'b654373': 0x0,
  '06f1ccc': 0x9d0,
  '2fc795a': 0xc00,
};
const MEM_SHIFT = buildHash && Object.prototype.hasOwnProperty.call(BUILD_MEM_SHIFT, buildHash)
  ? BUILD_MEM_SHIFT[buildHash] : 0;
const PREDICTED_RENDER_BASE = 0x500000 + MEM_SHIFT;
const PREDICTED_RENDER_END = 0x530000 + MEM_SHIFT;

function getArg(name, def = '') {
  const i = process.argv.indexOf('--' + name);
  if (i < 0) return def;
  const v = process.argv[i + 1];
  if (v === undefined || v.startsWith('--')) return def;
  return v;
}
const OPT = {
  code: getArg('code', ''),
  username: getArg('username', 'Bot'),
  create: process.argv.includes('--create'),
  start: process.argv.includes('--start'),
  spawn: getArg('spawn', ''),
  emitHz: Math.max(1, Math.min(60, Number(getArg('emit-hz', '10')) || 10)),
  debug: process.argv.includes('--debug'),
  gamepad: process.argv.includes('--gamepad'),
  server: getArg('server', ''),
  fuel: getArg('fuel', ''),
  hopperCapacity: getArg('hopper-capacity', ''),
  robot: getArg('robot', ''),
  slot: getArg('slot', ''),
  binary: process.argv.includes('--binary'),
  fieldFrame: process.argv.includes('--field-frame'),
  frameAlliance: getArg('frame-alliance', ''),
  hubOrder: getArg('hub-order', ''),
  expectBuild: getArg('expect-build', ''),
  noBuildCheck: process.argv.includes('--no-build-check'),
  allowPublic: process.argv.includes('--allow-public'),
};
globalThis.__RB_DEBUG = OPT.debug;
if (!fs.existsSync(path.join(ASSET_DIR, 'index.js')) || !fs.existsSync(path.join(ASSET_DIR, 'index.wasm'))) {
  console.error(`missing game assets in ${ASSET_DIR}; run: node prepare.mjs`);
  process.exit(2);
}
OPT.code = String(OPT.code || '').trim().toUpperCase();
log('engine options', JSON.stringify(OPT));
function optionError(error, msg) {
  console.error(msg);
  try { emit({ type: 'error', error, detail: msg }); } catch {}
  setTimeout(() => process.exit(2), 100);
}
const valueFlags = ['--code', '--username', '--spawn', '--server', '--fuel',
  '--hopper-capacity', '--robot', '--slot', '--frame-alliance', '--hub-order',
  '--expect-build', '--emit-hz', '--asset-dir'];
for (const flag of valueFlags) {
  const i = process.argv.indexOf(flag);
  if (i >= 0 && (i + 1 >= process.argv.length || process.argv[i + 1].startsWith('--'))) {
    optionError('missing_value', `${flag} needs a value`);
  }
}
if (process.argv.includes('--spectator')) {
  optionError('unknown_option', '--spectator was replaced by --slot spectator');
}
const SLOT_TARGETS = {
  redc: { name: 'redC', kind: 'seat', team: 0, row: 0 },
  red0: { name: 'redC', kind: 'seat', team: 0, row: 0 },
  red1: { name: 'red1', kind: 'seat', team: 0, row: 1 },
  red2: { name: 'red2', kind: 'seat', team: 0, row: 2 },
  redhp: { name: 'redHP', kind: 'seat', team: 0, row: 3 },
  bluec: { name: 'blueC', kind: 'seat', team: 1, row: 0 },
  blue0: { name: 'blueC', kind: 'seat', team: 1, row: 0 },
  blue1: { name: 'blue1', kind: 'seat', team: 1, row: 1 },
  blue2: { name: 'blue2', kind: 'seat', team: 1, row: 2 },
  bluehp: { name: 'blueHP', kind: 'seat', team: 1, row: 3 },
  referee: { name: 'referee', kind: 'referee' },
  spectator: { name: 'spectator', kind: 'spectator' },
};
if (OPT.slot) {
  const target = SLOT_TARGETS[String(OPT.slot).trim().toLowerCase()];
  if (!target) {
    optionError('invalid_slot',
      'invalid --slot: use redC/red0, red1, red2, redHP, blueC/blue0, blue1, blue2, blueHP, referee, or spectator');
  }
  OPT.slot = target.name;
  OPT.slotTarget = target;
} else {
  OPT.slot = null;
  OPT.slotTarget = null;
}
const NO_PLAY_SLOT = OPT.slot === 'referee' || OPT.slot === 'spectator';
if (OPT.code && !/^[A-Z0-9]{5}$/.test(OPT.code)) {
  optionError('invalid_code', 'invalid --code: use a 5-character room code');
}
if (OPT.hubOrder) {
  if (/^r(ed)?$/i.test(OPT.hubOrder)) OPT.hubOrder = 'red';
  else if (/^b(lue)?$/i.test(OPT.hubOrder)) OPT.hubOrder = 'blue';
  else optionError('invalid_hub_order', 'invalid --hub-order: use red or blue');
}
if (OPT.frameAlliance) {
  if (/^r(ed)?$/i.test(OPT.frameAlliance)) OPT.frameAlliance = 'red';
  else if (/^b(lue)?$/i.test(OPT.frameAlliance)) OPT.frameAlliance = 'blue';
  else optionError('invalid_frame_alliance', 'invalid --frame-alliance: use red or blue');
}
if (!OPT.username || OPT.username !== OPT.username.trim()
    || Buffer.byteLength(OPT.username, 'utf8') > 10
    || !/^[\x20-\x7e]+$/.test(OPT.username)) {
  console.error('invalid --username: use 1-10 printable ASCII characters without leading/trailing spaces');
  try { emit({ type: 'error', error: 'invalid_username' }); } catch {}
  setTimeout(() => process.exit(2), 100);
}
if (OPT.spawn) log('note: --spawn is not implemented yet; using the default seat');
if (OPT.fuel) {
  const fuelValue = String(OPT.fuel).replace('%', '');
  if (!['25', '50', '75', '100', '125', '150'].includes(fuelValue)) {
    console.error('invalid --fuel: use 25, 50, 75, 100, 125, or 150');
    try { emit({ type: 'error', error: 'invalid_fuel' }); } catch {}
    setTimeout(() => process.exit(2), 100);
  }
  log('fuel rule request', OPT.fuel);
}
if (OPT.robot !== '') {
  const n = Number(OPT.robot);
  if (!Number.isInteger(n) || n < 1 || n > 65535) {
    console.error('invalid --robot: use a robot id (1..65535)');
    try { emit({ type: 'error', error: 'invalid_robot' }); } catch {}
    setTimeout(() => process.exit(2), 100);
  }
  OPT.robot = n;
} else {
  OPT.robot = null;
}
if (OPT.hopperCapacity !== '') {
  const n = Number(OPT.hopperCapacity);
  if (!Number.isInteger(n) || n < 0 || n > 65535) {
    console.error('invalid --hopper-capacity: use 0..65535');
    try { emit({ type: 'error', error: 'invalid_hopper_capacity' }); } catch {}
    setTimeout(() => process.exit(2), 100);
  }
  OPT.hopperCapacity = n;
} else {
  OPT.hopperCapacity = null;
}

if (OPT.server) {
  let host = '';
  let port = '';
  const bracketed = OPT.server.match(/^\[([^\]]+)\]:(\d+)$/);
  const plain = OPT.server.match(/^([^:]+):(\d+)$/);
  if (bracketed) {
    host = bracketed[1]; port = bracketed[2];
  } else if (plain) {
    host = plain[1]; port = plain[2];
  } else {
    optionError('invalid_server', 'invalid --server: use HOST:PORT (IPv6 as [addr]:port)');
  }
  const portNum = Number(port);
  if (!host || /\s/.test(host) || /[\/?#@]/.test(host)
      || (!bracketed && !/^[A-Za-z0-9._-]+$/.test(host))
      || !Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
    optionError('invalid_server', 'invalid --server host/port');
  }
  if (bracketed && !net.isIPv6(host)) {
    optionError('invalid_server', 'invalid --server IPv6 address');
  }
  globalThis.location.host = OPT.server;
  globalThis.location.hostname = host;
  globalThis.location.port = port || '';
  globalThis.location.protocol = 'http:';
  globalThis.location.origin = 'http://' + OPT.server;
  globalThis.location.href = 'http://' + OPT.server + '/';
  log('using server', OPT.server);
}

const wslog = [];
let lastSeatPacket = null, roomSocket = null;
const wsById = new Map();
const wslogEnabled = OPT.debug || process.argv.includes('--wslog') || process.env.RB_WSLOG === '1';
let wsSeq = 0, wsOpen = 0, wsClosed = 0;
let role = null, lastRoomKey = '', matchEndScheduled = false;
let readyClicked = false, startClicked = false, fuelApplied = false, uiBusy = false;
let startClicks = 0, resultsClickScheduled = false, resultsPending = false;
let readyClickPending = false, readyClickTimer = null, resultsAt = 0;
let robotSelecting = false, lastRobotSelectAt = 0, robotSelectFails = 0, robotFailReported = false;
let earlyRoomSeen = false;
let lastReadyClickAt = 0;
let matchWasActive = false;
let roomResetTimer = null, seatDemoteTimer = null, seatMissingSince = 0, last41At = 0;
let matchStartedAt = 0, lastOurSeatAt = 0, shrinkKey = null;
let roomNames = new Set([OPT.username]);
let lastMatchTime = null;
let matchStarted = false;
let roomCode = OPT.code;
let host = false;
let seated = false;
let last41 = null;
let lastRoom06 = null;
let roomSeats = [];
let scores = { red: 0, blue: 0 };
let autoScores = { red: 0, blue: 0 };
let protocolVersion = null;
let lastCountdown = null;
let clockStarted = false, sawAutoClock = false, lastClockChangeAt = 0, last41Clock = null;
let matchEndTimer = null;
let ourAllianceCache = null;

function addPrintableNames(buf) {
  let run = '';
  const flush = () => {
    if (run.length >= 2 && run.length <= 24 && /^[\x20-\x7e]+$/.test(run)) {
      const s = run.trim();
      if (!s) return;
      if (s === roomCode || s.startsWith(roomCode)) return;
      if (s.includes('#')) return;
      if (!/[A-Za-z]/.test(s)) return;
      if (/^[0-9-]+$/.test(s)) return;
      if (/^["']/.test(s)) return;
      if (!/^(open|red|blue|auto|human|referee|private|public)$/i.test(s)) roomNames.add(s);
    }
    run = '';
  };
  for (const b of buf) {
    if (b >= 0x20 && b < 0x7f) run += String.fromCharCode(b);
    else flush();
  }
  flush();
}

let seatsKey = '';
let identityFatal = false;
function failIdentity(reason, detail) {
  if (identityFatal) return;
  identityFatal = true;
  log('identity failure:', reason, detail || '');
  emit({ type: 'error', error: reason, detail: detail || '' });
  setTimeout(() => process.exit(8), 100);
}
let joinFatal = false, spectatorFatal = false, spectatorExitTimer = null;
let slotMoveDone = false, slotMovePending = false, slotMoveTries = 0;
let slotMoveTimer = null, lastSlotMoveAt = 0, slotMoveOutcome = null;
function slotPending() {
  return !!OPT.slot && !slotMoveDone;
}
function failSpectator(detail) {
  if (OPT.slot) {
    log(`slot ${OPT.slot} unavailable`, detail || 'no driver seat');
    confirmSpectator([]);
    return;
  }
  if (spectatorFatal || identityFatal || joinFatal) return;
  spectatorFatal = true;
  log('joined without a driver seat; exiting', detail || '');
  emit({ type: 'error', error: 'spectator', detail: detail || '' });
  spectatorExitTimer = setTimeout(() => process.exit(7), 200);
}
function failJoin(reason, detail) {
  if (identityFatal || joinFatal) return;
  joinFatal = true;
  log('join failure:', reason, detail || '');
  emit({ type: 'error', error: reason, detail: detail || '' });
  setTimeout(() => process.exit(2), 100);
}
function emitRoom() {
  const key = `${roomCode}|${host}|${seated}|${role}|${!!flow.match}|${roomSeats.map(s => `${s.seat}:${s.name}:${s.robot_id}:${s.team_flag}:${s.alliance}:${s.ready}`).join(',')}`;
  if (key === lastRoomKey) return;
  lastRoomKey = key;
  emit({ type: 'room', code: roomCode, host, seated, role,
    match_active: !!flow.match, seats: roomSeats });
}

function resetMatchState(clearRoster = false) {
  matchStarted = false;
  flow.match = false;
  clockStarted = false;
  sawAutoClock = false;
  lastClockChangeAt = 0;
  last41Clock = null;
  matchEndScheduled = false;
  if (matchEndTimer) { clearTimeout(matchEndTimer); matchEndTimer = null; }
  readyClicked = false;
  startClicked = false;
  startClicks = 0;
  resultsClickScheduled = false;
  resultsPending = false;
  earlyRoomSeen = false;
  lastRoom06 = null;
  lastReadyClickAt = 0;
  readyClickPending = false;
  readyClickTimer = null;
  shrinkKey = null;
  seatsKey = '';
  matchWasActive = false;
  matchStartedAt = 0;
  for (const s of roomSeats) s.ready = null;
  lastRoomKey = '';
  if (roomResetTimer) { clearTimeout(roomResetTimer); roomResetTimer = null; }
  if (seatDemoteTimer) { clearTimeout(seatDemoteTimer); seatDemoteTimer = null; }
  seatMissingSince = 0;
  lastOurSeatAt = seated ? Date.now() : 0;
  last41At = 0;
  fuelVerifyFails = 0;
  fuelZeroSince = 0;
  poseCache.clear();
  poseMissUntil.clear();
  lastPose.clear();
  fuelAddr = 0;
  lastFuelScan = 0;
  lastFuelVerify = 0;
  lastFuelLocate = 0;
  fuelLocateFails = 0;
  fuelScanCursor = 0x10000;
  fuelSource = null;
  fuelVerified = false;
  liveFuelAddr = 0;
  liveFuelSource = null;
  liveFuelVerified = false;
  liveFuelLastVerify = 0;
  liveFuelVerifyFails = 0;
  liveFuelLocateFails = 0;
  lastLiveFuelLocate = 0;
  fuelPacket.clear();
  fuelPacketCount = 0;
  allianceByName.clear();
  allianceSourceByName.clear();
  ourAllianceCache = null;
  if (clearRoster) {
    roomSeats = [];
    roomNames = new Set();
    lastRoom06 = null;
  } else {
    for (const seat of roomSeats) {
      allianceByName.set(seat.name, seat.alliance);
      allianceSourceByName.set(seat.name, 'room');
      if (seat.name === OPT.username) ourAllianceCache = seat.alliance;
    }
  }
  cancelUiTimers();
  releaseInputs();
  lastMatchTime = null;
  lastCountdown = null;
  last41 = null;
  scores = { red: 0, blue: 0 };
  autoScores = { red: 0, blue: 0 };
  lastScoreKey = '';
}

function noteSeatPresence(ours) {
  if (NO_PLAY_SLOT) return;
  if (ours) {
    seatMissingSince = 0;
    lastOurSeatAt = Date.now();
    if (seatDemoteTimer) { clearTimeout(seatDemoteTimer); seatDemoteTimer = null; }
    if (spectatorExitTimer) {
      clearTimeout(spectatorExitTimer);
      spectatorExitTimer = null;
      spectatorFatal = false;
      seated = true;
      role = 'driver';
      log('seat returned before spectator exit; recovering');
      emitRoom();
    }
    return;
  }
  if (!seated) return;
  if (seatMissingSince) return;
  const delay = matchStarted ? 5000 : 2500;
  seatMissingSince = Date.now();
  seatDemoteTimer = setTimeout(() => {
    seatDemoteTimer = null;
    if (!seatMissingSince) return;
    if (resultsPending) return;
    if (seated && Date.now() - seatMissingSince >= delay) {
      seated = false;
      role = 'spectator';
      log(`seat not present for ${delay / 1000}s; demoting to spectator`);
      emitRoom();
      failSpectator(`seat missing for ${delay / 1000}s`);
    }
  }, delay + 200);
}

function clearRoomIdentity() {
  fuelApplied = false;
  roomSeats = [];
  roomNames = new Set();
  shrinkKey = null;
  allianceByName.clear();
  allianceSourceByName.clear();
  ourAllianceCache = null;
  seatsKey = '';
  lastRoomKey = '';
}

function applyRoom06(buf, cached = false) {
  const parsed = parseRoom06(buf);
  if (!parsed.seats.length) {
    if (NO_PLAY_SLOT && flow.joined && slotPending()
        && buf.includes(Buffer.from(OPT.username))) {
      confirmSpectator([]);
      return true;
    }
    // A parse miss is not evidence that the seat is gone. Keep the last good
    // list but debounce the missing-seat path so repeated empty packets can
    // demote/exit instead of leaving a zombie.
    log('room state parse produced no seats; keeping last good seat list');
    if (!resultsPending && flow.joined && seated && lastOurSeatAt
        && Date.now() - lastOurSeatAt > 15000) {
      log('no seat in any room packet for 15s; starting demotion');
      noteSeatPresence(false);
    }
    return false;
  }
  const prevOurs = roomSeats.find(s => s.name === OPT.username);
  const nextOurs = parsed.seats.find(s => s.name === OPT.username);
  const ourSeatChanged = (!!prevOurs !== !!nextOurs)
    || (prevOurs && nextOurs && (prevOurs.team_flag !== nextOurs.team_flag
      || prevOurs.robot_id !== nextOurs.robot_id || prevOurs.seat !== nextOurs.seat));
  const ourIdentityChanged = (!prevOurs && !!nextOurs)
    || (prevOurs && nextOurs && (prevOurs.team_flag !== nextOurs.team_flag
      || prevOurs.robot_id !== nextOurs.robot_id));
  const rosterChanged = roomSeats.length !== parsed.seats.length
    || roomSeats.some(old => {
      const cur = parsed.seats.find(s => s.name === old.name);
      return !cur || cur.team_flag !== old.team_flag
        || cur.robot_id !== old.robot_id || cur.seat !== old.seat;
    });
  const playStarted = matchStarted && clockStarted;
  if (roomSeats.length) {
    const oursNow = parsed.seats.some(s => s.name === OPT.username);
    const oursBefore = roomSeats.some(s => s.name === OPT.username);
    if (oursBefore && !oursNow) {
      if (NO_PLAY_SLOT) {
        confirmSpectator(parsed.seats);
        return true;
      }
      // A parsed packet that omits us starts the debounce; any packet that
      // contains us cancels it. Results-screen packets must not demote us.
      log('room packet omits our seat; keeping last good seat list');
      cancelReadyClick();
      lastReadyClickAt = 0;
      if (!resultsPending && !NO_PLAY_SLOT) noteSeatPresence(false);
      return false;
    }
    if (matchStarted && clockStarted) {
      const byName = new Map(parsed.seats.map(s => [s.name, s]));
      for (const old of roomSeats) {
        const cur = byName.get(old.name);
        if (!cur || cur.team_flag !== old.team_flag) {
          log('room roster changed during a match; keeping last good seat list');
          return false;
        }
      }
      if (parsed.seats.length < roomSeats.length) {
        log('room state lost seats during a match; keeping last good seat list');
        return false;
      }
    } else if (parsed.seats.length < roomSeats.length) {
      const omitted = roomSeats.filter(old =>
        !parsed.seats.some(s => s.name === old.name));
      // A player moved to SIDELINE/referee appears in a spectator record in
      // the same 0x06 packet, not in the driver list. Accept that shrink
      // immediately; a partial packet that lost a player does not contain the
      // omitted name at all.
      const movedToSpectator = omitted.length > 0
        && omitted.every(old => buf.includes(Buffer.from(old.name)));
      if (ourIdentityChanged && nextOurs) {
        log('our seat/team changed; accepting the smaller snapshot');
        shrinkKey = null;
      } else if (movedToSpectator) {
        log('omitted seat(s) appear as spectators; accepting the smaller snapshot');
        shrinkKey = null;
      } else {
        // Lobby shrink: require the same smaller snapshot twice so one partial
        // packet cannot drop teammates.
        const key = JSON.stringify(parsed.seats.map(s => s.name));
        if (shrinkKey !== key) {
          shrinkKey = key;
          log('room snapshot shrank; waiting for confirmation');
          return false;
        }
        shrinkKey = null;
      }
    } else {
      shrinkKey = null;
    }
  }
  roomSeats = parsed.seats;
  if (rosterChanged && !playStarted) {
    // A pre-clock seat/robot/slot move invalidates cached poses; only our own
    // seat change should reset the READY throttle.
    log('room roster/slot changed; clearing pose caches');
    poseCache.clear();
    poseMissUntil.clear();
    lastPose.clear();
    if (ourSeatChanged) {
      readyClicked = false;
      lastReadyClickAt = 0;
      startClicked = false;
      startClicks = 0;
      cancelReadyClick();
    }
  }
  if (roomSeats.some(s => s.name === OPT.username)) noteSeatPresence(true);
  if (roomSeats.length) {
    const names = roomSeats.map(s => s.name);
    // Name-keyed identity is only ambiguous when OUR name is duplicated. Two
    // unrelated humans with the same name must not kill every bot in the room.
    if (names.filter(n => n === OPT.username).length > 1) {
      failIdentity('duplicate_names', names.join(','));
      return roomSeats;
    }
    // The player records are the real occupants; drop printable-run noise.
    roomNames = new Set(names);
    if (OPT.username) roomNames.add(OPT.username);
    const seatNames = new Set(names);
    for (const n of [...allianceByName.keys()]) {
      if (!seatNames.has(n)) {
        allianceByName.delete(n);
        allianceSourceByName.delete(n);
      }
    }
  }
  // The team byte (0 red, 1 blue) is authoritative when present; the seat
  // order fallback (first 3 red, next 3 blue) covers older builds.
  for (const seat of roomSeats) {
    allianceByName.set(seat.name, seat.alliance);
    allianceSourceByName.set(seat.name, 'room');
    if (seat.name === OPT.username) ourAllianceCache = seat.alliance;
  }
  const key = roomSeats.map(s => `${s.seat}:${s.name}:${s.robot_id}:${s.team_flag}:${s.alliance}:${s.ready}`).join('|');
  if (key !== seatsKey) {
    seatsKey = key;
    emit({ type: 'seats', code: roomCode, seats: roomSeats });
  }
  if (flow.joined) {
    const ours = roomSeats.some(s => s.name === OPT.username);
    if (matchStarted && clockStarted && seated && !ours) {
      log('seat missing during match; debouncing');
      noteSeatPresence(false);
      return false;
    }
    if (!ours) {
      if (!resultsPending && !NO_PLAY_SLOT) noteSeatPresence(false);
      return false;
    }
    if (!seated || role !== 'driver') {
      seated = true;
      role = 'driver';
      emitRoom();
    }
    const ourSeat = roomSeats.find(s => s.name === OPT.username);
    if (ourSeat && ourSeat.ready === true) readyClicked = true;
    if (!resultsPending && !NO_PLAY_SLOT && !slotPending()) {
      readyIfNeeded();
      const ourSeatNow = roomSeats.find(s => s.name === OPT.username);
      if (!cached && host && OPT.start && !startClicked && !matchStarted && !uiBusy
          && roomSeats.length && roomSeats.every(s => s.ready === true)
          && (OPT.robot == null || (ourSeatNow && ourSeatNow.robot_id === OPT.robot))) {
        startClicked = true;
        uiLater(() => clickStartWhenReady(0), 1000);
      }
    }
  }
  if (NO_PLAY_SLOT && flow.joined && roomSeats.some(s => s.name === OPT.username)) {
    // A stale packet still seats us; retry only if the move had succeeded.
    if (slotMoveDone && (slotMoveOutcome === 'spectator' || slotMoveOutcome === 'referee')) {
      slotMoveDone = false;
      slotMoveOutcome = null;
    }
  }
  maybeSelectRobot();
  maybeMoveToSlot();
  return true;
}

function confirmSpectator(seats = []) {
  slotMoveDone = true;
  slotMovePending = false;
  slotMoveOutcome = OPT.slotTarget && OPT.slotTarget.kind === 'referee'
    ? 'referee' : 'spectator';
  seated = false;
  role = 'spectator';
  roomSeats = seats;
  roomNames = new Set(seats.map(s => s.name));
  seatsKey = '';
  emitRoom();
  log('spectating');
}

function slotSeatRow(name, team) {
  const teamSeats = roomSeats.filter(s => s.team_flag === team)
    .sort((a, b) => a.seat - b.seat);
  return teamSeats.findIndex(s => s.name === name);
}

function slotSeatName(team, row) {
  const side = team === 1 ? 'blue' : 'red';
  if (row === 0) return side + 'C';
  if (row === 3) return side + 'HP';
  return side + row;
}

function startSlotMove(target, done) {
  const seat = roomSeats.find(s => s.name === OPT.username);
  if (!seat) { done(); return; }
  const row = Math.max(0, slotSeatRow(OPT.username, seat.team_flag));
  const sx = seat.team_flag === 1 ? 535 : 100;
  const sy = 263 + row * 64;
  const tx = target.team == null ? target.x : (target.team === 1 ? 535 : 100);
  const ty = target.row == null ? target.y : 263 + target.row * 64;
  slotMoveTries++;
  lastSlotMoveAt = Date.now();
  slotMovePending = true;
  cancelReadyClick();
  log(`moving to slot ${OPT.slot}`, 'source', sx, sy, 'target', tx, ty,
    'attempt', slotMoveTries);
  globalThis.__ctl.click(sx, sy);
  slotMoveTimer = uiLater(() => {
    globalThis.__ctl.click(tx, ty);
    slotMoveTimer = uiLater(() => {
      slotMoveTimer = null;
      slotMovePending = false;
      done();
    }, 1800);
  }, 500);
}

function retrySlotMove() {
  if (slotMoveDone) return;
  uiLater(() => {
    lastSlotMoveAt = 0;
    maybeMoveToSlot();
  }, 800);
}

function maybeMoveToSlot() {
  if (!OPT.slot || !OPT.slotTarget || slotMoveDone || slotMovePending) return;
  if (!flow.joined) return;
  if (robotSelecting || uiBusy) return;
  if (Date.now() - lastSlotMoveAt < 1000) return;
  const target = OPT.slotTarget;
  const seat = roomSeats.find(s => s.name === OPT.username);

  if (!seated || !seat) {
    if (NO_PLAY_SLOT) {
      if (!slotMoveDone) {
        log(`slot ${OPT.slot} active`, 'joined without a driver seat');
        slotMoveDone = true;
        slotMoveOutcome = target.kind;
      }
    } else {
      log(`slot ${OPT.slot} unavailable`, 'no driver seat');
      slotMoveDone = true;
      slotMoveOutcome = 'denied';
    }
    return;
  }

  if (target.kind === 'seat') {
    const row = slotSeatRow(OPT.username, seat.team_flag);
    if (seat.team_flag === target.team && row === target.row) {
      log(`slot ${OPT.slot} already selected`);
      slotMoveDone = true;
      slotMoveOutcome = 'seat';
      readyIfNeeded();
      return;
    }
    const teamSeats = roomSeats.filter(s => s.team_flag === target.team)
      .sort((a, b) => a.seat - b.seat);
    const occupant = teamSeats[target.row];
    if (occupant && occupant.name !== OPT.username) {
      log(`slot ${OPT.slot} occupied by ${occupant.name}`);
      slotMoveDone = true;
      slotMoveOutcome = 'occupied';
      readyIfNeeded();
      return;
    }
    startSlotMove({ team: target.team, row: target.row }, () => {
      const after = roomSeats.find(s => s.name === OPT.username);
      if (!after) {
        log(`slot ${OPT.slot} unavailable`, 'no driver seat after move');
        confirmSpectator([]);
        return;
      }
      const afterRow = slotSeatRow(OPT.username, after.team_flag);
      if (after.team_flag === target.team && afterRow === target.row) {
        log(`slot ${OPT.slot} selected`);
        slotMoveDone = true;
        slotMoveOutcome = 'seat';
        readyIfNeeded();
        return;
      }
      if (after.team_flag === target.team && afterRow >= 0 && afterRow < target.row) {
        log(`slot ${OPT.slot} unavailable`,
          `room placed this player at ${slotSeatName(after.team_flag, afterRow)} (slots compact)`);
        slotMoveDone = true;
        slotMoveOutcome = 'compacted';
        readyIfNeeded();
        return;
      }
      if (slotMoveTries >= 2) {
        log(`slot ${OPT.slot} unavailable`,
          !host ? 'no permission (non-host cannot self-move to that seat)'
            : 'move rejected');
        slotMoveDone = true;
        slotMoveOutcome = 'denied';
        readyIfNeeded();
        return;
      }
      retrySlotMove();
    });
    return;
  }

  if (target.kind === 'referee' && !host) {
    log('slot referee denied', 'the referee SIDELINE slot is host-only');
    slotMoveDone = true;
    slotMoveOutcome = 'denied';
    return;
  }

  const coords = target.kind === 'referee'
    ? { x: 190, y: 530 } : { x: 215, y: 610 };
  startSlotMove(coords, () => {
    if (role === 'spectator' || !seated) {
      slotMoveDone = true;
      slotMoveOutcome = target.kind;
      return;
    }
    if (slotMoveTries >= 3) {
      log(`slot ${OPT.slot} unavailable`, 'move rejected (occupied or no permission)');
      slotMoveDone = true;
      slotMoveOutcome = 'denied';
      return;
    }
    retrySlotMove();
  });
}

function parse41(buf) {
  last41 = buf;
  last41At = Date.now();
  if (buf.length >= 10) {
    const dv0 = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    lastCountdown = dv0.getFloat32(6, true);
  }
  if (buf.length >= 18) {
    // Decoded from a scoreboard capture: u16 red/blue totals at +14/+16.
    scores = { red: buf.readUInt16LE(14), blue: buf.readUInt16LE(16) };
  }
  if (buf.length >= 30) {
    // Auto-only breakdown at +18/+28; freezes when auto ends.
    autoScores = { red: buf.readUInt16LE(18), blue: buf.readUInt16LE(28) };
  }
  if (buf.length >= 14) {
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    let t = dv.getFloat32(10, true);
    if (!Number.isFinite(t)) t = null;
    // A spectator that joins mid-match never sees the pre-auto countdown, so
    // sawAutoClock stays false and this guard would reject the live positive
    // clock forever. Once the match has been active for a moment, accept the
    // current clock; a stale frame from the previous match is gone by then.
    const midMatchSpectator = flow.match && matchStarted && role === 'spectator'
      && matchStartedAt && Date.now() - matchStartedAt > 1000;
    if (t != null && (sawAutoClock || t >= 143.0 || t <= 0.05
        || (midMatchSpectator && t > 0.05 && t < 143.0))) {
      if (t !== last41Clock) {
        last41Clock = t;
        lastClockChangeAt = Date.now();
      }
      lastMatchTime = t;
      if (t >= 143.0) sawAutoClock = true;
      if (t > 0.05) clockStarted = true;
    } else if (t != null) {
      // A stale positive teleop clock from the previous match must not make
      // the new countdown look like a live match.
      log('ignoring stale pre-auto clock', t);
    }
  }
}

function onMatchStart() {
  const ended = flow.match && clockStarted && lastMatchTime != null && lastMatchTime <= 0.05;
  // Use clock progress, not packet arrival: 0x41 can keep flowing with a
  // frozen/rejected clock during a pause or abort.
  const lastProgress = lastClockChangeAt || last41At;
  const stale = flow.match && (clockStarted
    ? (lastProgress ? Date.now() - lastProgress > 1500 : true)
    : matchStartedAt && Date.now() - matchStartedAt > 2500);
  if (resultsPending) {
    // The results screen is not a match. A real rematch can only start after
    // the first back-to-room click at 3.5 s; anything earlier is a duplicate.
    if (Date.now() - resultsAt < 3500) {
      log('ignoring duplicate match_start while results are pending');
      return;
    }
    log('new match_start after results; clearing results timers');
    resultsPending = false;
    resultsClickScheduled = false;
    cancelUiTimers();
  }
  // Match start is idempotent per match: /multi/match and match_start both
  // fire within the first couple of seconds. A genuinely new countdown after
  // that resets the match.
  if (flow.match && !ended && !stale) return;
  const savedRoom06 = lastRoom06;
  resetMatchState(false);
  flow.match = true;
  matchStarted = true;
  matchWasActive = true;
  matchStartedAt = Date.now();
  startClicks = 0;
  resultsPending = false;
  readyClicked = true;
  startClicked = true;
  // Seat order does not change during a match; re-apply it after the reset
  // cleared the identity maps.
  if (savedRoom06) applyRoom06(savedRoom06);
  emit({ type: 'match', phase: 'countdown', substage: 'prematch',
    time: null, seats: roomSeats });
  if (flow.joined) emitRoom();
}

const CHAT_TYPE = 0x14;
const CHAT_NAME_LEN = 24;
const CHAT_TEXT_LEN = 96;
const CHAT_TAIL_LEN = 9;
const chatPending = [];

function chatText(buf, start, len) {
  const end = Math.min(buf.length, start + len);
  if (start >= end) return '';
  return buf.subarray(start, end).toString('utf8').replace(/\0[\s\S]*$/, '').trimEnd();
}

function parseChat(buf) {
  if (buf.length < 1 + CHAT_NAME_LEN) return;
  const name = chatText(buf, 1, CHAT_NAME_LEN);
  const text = chatText(buf, 1 + CHAT_NAME_LEN, CHAT_TEXT_LEN);
  if (!text) return;
  const kind = buf.length > 1 + CHAT_NAME_LEN + CHAT_TEXT_LEN
    ? buf[1 + CHAT_NAME_LEN + CHAT_TEXT_LEN] : 0;
  const system = !name;
  emit({ type: 'chat', name, text, system, kind });
  log('chat', system ? '(room)' : name, text);
}

function queueChat(text) {
  const msg = String(text == null ? '' : text).replace(/[\r\n]+/g, ' ').trim();
  if (!msg) {
    log('chat ignored: empty message');
    return false;
  }
  const bytes = Buffer.from(msg, 'utf8');
  let cut = Math.min(bytes.length, CHAT_TEXT_LEN);
  // Do not split a multibyte UTF-8 sequence at the 96-byte boundary.
  while (cut > 0 && cut < bytes.length && (bytes[cut] & 0xc0) === 0x80) cut--;
  const pkt = Buffer.alloc(1 + CHAT_TEXT_LEN);
  pkt[0] = CHAT_TYPE;
  bytes.copy(pkt, 1, 0, cut);
  if (chatPending.length >= 20) {
    log('chat queue full; dropping message');
    return false;
  }
  chatPending.push({ pkt, text: msg });
  flushChat();
  return true;
}

function flushChat() {
  if (!roomSocket || roomSocket.readyState !== 1 || !flow.joined || !chatPending.length) return;
  while (chatPending.length) {
    const item = chatPending[0];
    try {
      const ab = item.pkt.buffer.slice(item.pkt.byteOffset,
        item.pkt.byteOffset + item.pkt.byteLength);
      roomSocket.send(ab);
      chatPending.shift();
      log('chat sent', item.text);
    } catch (e) {
      log('chat send error', String(e));
      break;
    }
  }
}

function handleServerFrame(buf, wsId) {
  if (!buf || !buf.length) return;
  const type = buf[0];
  const roomId = roomSocket ? roomSocket.__rbId : null;
  if (type === CHAT_TYPE) {
    if (roomId && wsId && wsId !== roomId) {
      log('ignoring chat frame from a non-room socket', wsId);
      return;
    }
    if (!roomSocket && wsId) roomSocket = wsById.get(wsId) || null;
    parseChat(buf);
    return;
  }
  if ((type === 0x41 || type === 0x42)) {
    if (roomId && wsId && wsId !== roomId) {
      log('ignoring match/fuel frame from a non-room socket', wsId);
      return;
    }
    if (!roomSocket && wsId) roomSocket = wsById.get(wsId) || null;
  }
  if (type === 0x06) {
    // The room-list socket can carry room-state-looking frames too. Until the
    // seat packet identifies the room socket, accept only a packet that
    // already contains our seat; the 0x07 seat send is the definitive tag.
    if (roomId && wsId && wsId !== roomId) {
      log('ignoring 0x06 from a non-room socket', wsId);
      return;
    }
    if (!roomSocket) {
      const pre = parseRoom06(buf);
      if (!pre.seats.some(s => s.name === OPT.username)) {
        log('ignoring pre-seat 0x06 from an auxiliary socket');
        return;
      }
      if (wsId) roomSocket = wsById.get(wsId) || null;
    }
    // room state: room code at 1..5, then seat records in seat order.
    const nextCode = buf.subarray(1, 6).toString('latin1').trim().toUpperCase();
    if (!/^[A-Z0-9]{5}$/.test(nextCode)) {
      log('ignoring room packet with malformed code');
      return;
    }
    if (roomCode && nextCode !== roomCode) {
      log('room code changed', roomCode, '->', nextCode);
      clearRoomIdentity();
      lastRoom06 = null;
      resetMatchState(false);
    }
    roomCode = nextCode || roomCode;
    if (OPT.code && roomCode && roomCode.toUpperCase() !== OPT.code.toUpperCase()) {
      failJoin('room_code_mismatch', `joined ${roomCode}, expected ${OPT.code}`);
      return;
    }
    addPrintableNames(buf);
    const accepted = applyRoom06(buf);
    if (accepted) {
      // Only an accepted packet becomes the last-good seat source or tags the
      // room socket; a stale/partial packet must not steal either.
      lastRoom06 = Buffer.from(buf);
    }
    if (globalThis.__RB_DEBUG) log('ROOM06', buf.toString('hex'));
    log('room state', roomCode, 'names', [...roomNames].slice(0, 12), 'len', buf.length);
    if (flow.joined && !identityFatal) emitRoom();
  } else if (type === 0x41) {
    parse41(buf);
  } else if (type === 0x21) {
    // S->C protocol hello: 21 00 01 00 00 (version at byte 2)
    if (buf.length >= 3 && buf[2] !== 1) {
      log('protocol version mismatch: server', buf[2], 'engine expects 1');
      emit({ type: 'error', error: 'protocol_mismatch', server: buf[2], expected: 1 });
      setTimeout(() => process.exit(4), 100);
    }
    const v = buf.length >= 3 ? buf[2] : null;
    if (v !== protocolVersion) {
      protocolVersion = v;
      emit({ type: 'protocol', version: protocolVersion });
    }
  } else if (type === 0x42) {
    parseFuelPacket(buf);
  }
}

const NativeWS = globalThis.WebSocket;
globalThis.WebSocket = class extends NativeWS {
  constructor(url, protocols) {
    super(url, protocols);
    const id = ++wsSeq;
    this.__rbId = id;
    wsById.set(id, this);
    this.binaryType = 'arraybuffer';
    this.addEventListener('message', (e) => {
      let buf = null;
      if (e.data instanceof ArrayBuffer) buf = Buffer.from(e.data);
      else if (ArrayBuffer.isView(e.data)) buf = Buffer.from(e.data.buffer, e.data.byteOffset, e.data.byteLength);
      else if (typeof e.data === 'string') buf = Buffer.from(e.data, 'latin1');
      if (buf) {
        if (wslogEnabled) {
          wslog.push({ dir: 'recv', len: buf.length, hex: buf.toString('hex'), t: Date.now() });
          if (wslog.length > 20000) wslog.splice(0, 10000);
        }
        handleServerFrame(buf, id);
      }
    });
    this.__rbOpened = false;
    this.addEventListener('open', () => {
      this.__rbOpened = true;
      wsOpen++;
      if (globalThis.__RB_DEBUG) log('WS open', id, url);
      emit({ type: 'ws', state: 'open', id, url });
    });
    this.addEventListener('close', (e) => {
      if (this.__rbOpened) {
        wsOpen = Math.max(0, wsOpen - 1);
        wsClosed++;
      }
      const room = this === roomSocket;
      const clean = !!e.wasClean;
      log(`ws ${room ? 'room' : 'aux'} close code=${e.code} clean=${clean} reason=${e.reason || ''}`);
      if (wslogEnabled) {
        wslog.push({ dir: 'close', id, code: e.code, reason: e.reason,
          wasClean: clean, room, url, t: Date.now() });
      }
      emit({ type: 'ws', state: 'close', id, code: e.code, reason: e.reason,
        url, room, was_clean: clean });
      wsById.delete(id);
      // Only the room socket is a session close. Auxiliary lobby/queue
      // sockets close with 1006 routinely and must not stop the driver.
      if (!room) return;
      roomSocket = null;
    });
    this.addEventListener('error', () => {
      if (globalThis.__RB_DEBUG) log('WS error', id);
      emit({ type: 'ws', state: 'error', id, url });
    });
    const s = this.send.bind(this);
    this.send = (data) => {
      let buf = null;
      if (typeof data === 'string') buf = Buffer.from(data, 'latin1');
      else if (data instanceof ArrayBuffer) buf = Buffer.from(data);
      else if (ArrayBuffer.isView(data)) buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
      if (buf) {
        if (buf[0] === 0x07) {
          lastSeatPacket = Buffer.from(buf);
          roomSocket = this;
          if (globalThis.__RB_DEBUG) log('SEAT07', buf.toString('hex'));
          setTimeout(() => { if (robotSelectionPending()) maybeSelectRobot(); }, 1200);
        }
        if (wslogEnabled) {
          wslog.push({ dir: 'send', len: buf.length, hex: buf.toString('hex'), t: Date.now() });
          if (wslog.length > 20000) wslog.splice(0, 10000);
        }
        if (globalThis.__RB_DEBUG && buf[0] === 0x40) {
          const h = buf.toString('hex');
          if (h !== globalThis.__lastInputHex) { globalThis.__lastInputHex = h; log('INPUT', h); }
        }
      }
      return s(data);
    };
  }
};
globalThis.__wslog = wslog;

const Module = {
  canvas,
  locateFile: (f) => path.join(ASSET_DIR, f),
  wasmBinary: fs.readFileSync(path.join(ASSET_DIR, 'index.wasm')),
  print: (s) => log('[out]', s),
  printErr: (s) => console.error('[err]', s),
  onRuntimeInitialized: () => { globalThis.__ready = true; log('RUNTIME INIT'); },
  setStatus: (s) => { if (s) log('[status]', s); },
  noExitRuntime: true,
};
globalThis.Module = Module;

let mem = null;
const origInstantiate = WebAssembly.instantiate;
WebAssembly.instantiate = async function (bin, imports) {
  const r = await origInstantiate.call(this, bin, imports);
  const inst = r.instance || r;
  globalThis.__wasm = inst;
  mem = Object.values(inst.exports).find((v) => v instanceof WebAssembly.Memory) || inst.exports.memory;
  log('wasm memory', mem && mem.buffer.byteLength);
  return r;
};

let rafCount = 0;
const origRAF = globalThis.requestAnimationFrame;
globalThis.requestAnimationFrame = (cb) => { rafCount++; return origRAF(cb); };

process.on('uncaughtException', (e) => {
  console.error('UNCAUGHT', e);
  try { emit({ type: 'error', error: 'uncaught', detail: String(e) }); } catch {}
  setTimeout(() => process.exit(1), 100);
});
process.on('unhandledRejection', (e) => {
  console.error('UNHANDLED', e);
  try { emit({ type: 'error', error: 'unhandled_rejection', detail: String(e) }); } catch {}
  setTimeout(() => process.exit(1), 100);
});

// ---------------------------------------------------------------------------
// wasm memory helpers
// ---------------------------------------------------------------------------

function u8() { return new Uint8Array(mem.buffer); }
function dv() { return new DataView(mem.buffer); }
function f32(off) { return dv().getFloat32(off, true); }
function u16(off) { return dv().getUint16(off, true); }
function u32(off) { return dv().getUint32(off, true); }
function inField(x, y) { return x > -12 && x < 12 && y > -8 && y < 8; }

let fuelAddr = 0;
let lastFuelScan = 0;
let lastFuelVerify = 0;
let fuelPacketCount = 0;
let fuelSource = null;
let fuelVerified = false;
let fuelVerifyFails = 0;
let fuelZeroSince = 0;
const FUEL_Z_OFFSET = Math.round(0.045 * 4096);
let lastFuelLocate = 0;
let fuelLocateFails = 0;
let fuelScanCursor = 0x10000;
// The 7-byte array above is the start/presence table. The simulation keeps a
// separate 6-byte live position array: x u16, y u16, z u16, all offset-binary.
let liveFuelAddr = 0;
let liveFuelSource = null;
let liveFuelVerified = false;
let liveFuelLastVerify = 0;
let liveFuelVerifyFails = 0;
let liveFuelLocateFails = 0;
let lastLiveFuelLocate = 0;
const FUEL_TABLE_ONLY = process.env.RB_FUEL_TABLE_ONLY === '1';
const fuelPacket = new Map();
let initialFuelPacket = null;

function parseFuelPacket(buf) {
  if (buf.length < 9) return;
  const total = buf.readUInt16LE(5);
  const n = buf.readUInt16LE(7);
  if (total !== fuelPacketCount) {
    fuelPacketCount = total;
    fuelScanCursor = 0x10000;
    lastFuelLocate = 0;
    fuelLocateFails = 0;
    fuelAddr = 0;
    fuelSource = null;
    fuelVerified = false;
    fuelVerifyFails = 0;
    fuelZeroSince = 0;
    liveFuelAddr = 0;
    liveFuelSource = null;
    liveFuelVerified = false;
    liveFuelLastVerify = 0;
    liveFuelVerifyFails = 0;
    liveFuelLocateFails = 0;
    lastLiveFuelLocate = 0;
    fuelPacket.clear();
  }
  let added = 0;
  for (let i = 0; i < n; i++) {
    const off = 9 + i * 24;
    if (off + 24 > buf.length) break;
    const id = buf.readUInt16LE(off);
    if (id >= total && total > 0) continue;
    const rec = {
      id,
      count: buf.readUInt16LE(off + 2),
      flags: buf.readUInt32LE(off + 8),
      seen: Date.now(),
      x: buf.readUInt16LE(off + 12),
      y: buf.readUInt16LE(off + 14),
      z: buf.readUInt16LE(off + 16),
      vx: buf.readUInt16LE(off + 18),
      vy: buf.readUInt16LE(off + 20),
      vz: buf.readUInt16LE(off + 22),
    };
    const prev = fuelPacket.get(id);
    if (!prev || prev.count !== rec.count || prev.flags !== rec.flags
        || prev.x !== rec.x || prev.y !== rec.y || prev.z !== rec.z
        || prev.vx !== rec.vx || prev.vy !== rec.vy || prev.vz !== rec.vz) {
      added++;
    }
    fuelPacket.set(id, rec);
  }
  if (!initialFuelPacket && added) initialFuelPacket = [...fuelPacket.values()].map(r => ({ ...r }));
}

function fuelCandidateBases() {
  if (!mem || !fuelPacketCount) return [];
  const a = u8();
  const hay = Buffer.from(a.buffer, a.byteOffset, a.byteLength);
  const all = [...fuelPacket.values()].filter(r => r.id < fuelPacketCount)
    .sort((x, y) => y.seen - x.seen);
  const present = all.filter(r => r.count > 0);
  const probes = present.length
    ? [...present.slice(0, 5), ...all.filter(r => r.count === 0).slice(0, 5)]
    : all.slice(0, 10);
  if (!probes.length) return [];
  const bases = new Map();
  const pat = Buffer.alloc(4);
  for (const probe of probes) {
    pat.writeUInt16LE(probe.x, 0);
    pat.writeUInt16LE(probe.y, 2);
    let pos = 0, hits = 0;
    while (hits++ < 60) {
      const hit = hay.indexOf(pat, pos);
      if (hit < 0) break;
      pos = hit + 1;
      const base = hit - 1 - probe.id * 7;
      if (base < 0) continue;
      let total = 0, ok = 0, presentMatches = 0, absentMatches = 0;
      for (const q of probes) {
        const res = fuelProbeResult(a, base + q.id * 7, q, 3);
        if (res === 'invalid') continue;
        total++;
        if (res === 'present') { ok++; presentMatches++; }
        else if (res === 'absent') { ok++; absentMatches++; }
      }
      if (total >= Math.min(4, probes.length) && ok >= Math.ceil(total * 0.7)
          && (presentMatches >= 1 || present.length === 0)) {
        bases.set(base, { base, total, ok, presentMatches, absentMatches });
      }
    }
  }
  return [...bases.values()].sort((x, y) => x.base - y.base);
}

function locateFuelFromPacketInner() {
  if (!mem || !fuelPacketCount) return 0;
  const deadline = Date.now() + 1000;
  const a = u8();
  const hay = Buffer.from(a.buffer, a.byteOffset, a.byteLength);
  const candidates = [...fuelPacket.values()].filter(r => r.id < fuelPacketCount);
  const present = candidates.filter(r => r.count > 0);
  const recent = candidates.sort((a, b) => b.seen - a.seen);
  const probes = present.length
    ? [...present.slice(0, 5), ...recent.filter(r => r.count === 0).slice(0, 5)]
    : recent.slice(0, 10);
  if (!probes.length) return 0;
  const pat = Buffer.alloc(4);
  for (const probe of probes) {
    pat.writeUInt16LE(probe.x, 0);
    pat.writeUInt16LE(probe.y, 2);
    let pos = 0, hits = 0;
    while (hits++ < 40) {
      if (Date.now() > deadline) { log('fuel locate timed out'); return 0; }
      const hit = hay.indexOf(pat, pos);
      if (hit < 0) break;
      pos = hit + 1;
      const base = hit - 1 - probe.id * 7;
      if (base < 0) continue;
      let ok = 0, total = 0, presentMatches = 0, allAbsent = true;
      for (const q of probes) {
        const res = fuelProbeResult(a, base + q.id * 7, q, 3);
        if (res === 'invalid') continue;
        total++;
        if (res === 'absent') { ok++; continue; }
        allAbsent = false;
        if (res === 'present') { ok++; presentMatches++; }
      }
      if (total >= Math.min(4, probes.length) && ok >= Math.ceil(total * 0.7)
          && (presentMatches >= 1 || (present.length === 0 && allAbsent))) {
        fuelAddr = base;
        fuelSource = 'packet';
        fuelVerified = true;
        log('fuel array at', '0x' + base.toString(16), 'count', fuelPacketCount);
        return base;
      }
    }
  }
  return 0;
}

function locateFuelFromPacket() {
  return locateFuelFromPacketInner();
}

function validFuelRecord(a, off) {
  if (off + 7 > a.length) return false;
  const f = a[off];
  if (f !== 0 && f !== 1) return false;
  if (f === 0) return true; // consumed/absent records may be zeroed
  const z = a[off + 5] | (a[off + 6] << 8);
  return z >= 30000 && z <= 40000;
}

function fuelProbeResult(a, off, p, tol) {
  if (!validFuelRecord(a, off)) return 'invalid';
  if (p.count === 0) return a[off] === 0 ? 'absent' : 'mismatch';
  if (a[off] === 0) return 'mismatch';
  const mx = a[off + 1] | (a[off + 2] << 8);
  const my = a[off + 3] | (a[off + 4] << 8);
  const mz = a[off + 5] | (a[off + 6] << 8);
  if (Math.abs(mx - p.x) <= tol && Math.abs(my - p.y) <= tol
      && Math.abs((mz + FUEL_Z_OFFSET) - p.z) <= tol + 1) return 'present';
  return 'mismatch';
}

function liveFuelProbeResult(a, off, p, tol = 3, ztol = 5) {
  if (off < 0 || off + 6 > a.length) return 'invalid';
  const x = a[off] | (a[off + 1] << 8);
  const y = a[off + 2] | (a[off + 3] << 8);
  const z = a[off + 4] | (a[off + 5] << 8);
  if (Math.abs(x - p.x) <= tol && Math.abs(y - p.y) <= tol
      && Math.abs((z + FUEL_Z_OFFSET) - p.z) <= ztol) return 'present';
  return 'mismatch';
}

function locateLiveFuelFromPacket() {
  if (!mem || !fuelPacketCount) return 0;
  const now = Date.now();
  const backoff = liveFuelLocateFails >= 4 ? 10000 : 2000;
  if (now - lastLiveFuelLocate < backoff) return 0;
  lastLiveFuelLocate = now;
  const present = [...fuelPacket.values()]
    .filter(r => r.id < fuelPacketCount && r.count > 0)
    .sort((a, b) => b.seen - a.seen);
  const probes = present.slice(0, 8);
  // 0x42 present records track airborne fuel. A match with only a couple in
  // flight is not enough to disambiguate a 6-byte run from random heap data.
  if (probes.length < 4) return 0;
  const a = u8();
  const hay = Buffer.from(a.buffer, a.byteOffset, a.byteLength);
  const deadline = now + 800;
  const pat = Buffer.alloc(4);
  for (const probe of probes.slice(0, 3)) {
    pat.writeUInt16LE(probe.x, 0);
    pat.writeUInt16LE(probe.y, 2);
    let pos = 0, hits = 0;
    while (hits++ < 250) {
      if (Date.now() > deadline) {
        log('live fuel locate timed out');
        return 0;
      }
      const hit = hay.indexOf(pat, pos);
      if (hit < 0) break;
      pos = hit + 1;
      const base = hit - probe.id * 6;
      if (base < 0 || base + fuelPacketCount * 6 > a.length) continue;
      let checked = 0, ok = 0, inFieldCount = 0;
      for (const q of probes) {
        const res = liveFuelProbeResult(a, base + q.id * 6, q);
        if (res === 'invalid') break;
        checked++;
        if (res === 'present') {
          ok++;
          const lo = base + q.id * 6;
          const lx = ((a[lo] | (a[lo + 1] << 8)) - 0x8000) / 4096;
          const ly = ((a[lo + 2] | (a[lo + 3] << 8)) - 0x8000) / 4096;
          if (inField(lx, ly)) inFieldCount++;
        }
      }
      if (checked >= Math.min(5, probes.length)
          && ok >= Math.ceil(checked * 0.8)
          && inFieldCount >= Math.max(1, Math.ceil(ok * 0.6))) {
        liveFuelAddr = base;
        liveFuelSource = 'packet';
        liveFuelVerified = true;
        liveFuelVerifyFails = 0;
        liveFuelLocateFails = 0;
        lastLiveFuelLocate = now;
        log('live fuel array at', '0x' + base.toString(16), 'count', fuelPacketCount,
          'probes', ok + '/' + checked);
        return base;
      }
    }
  }
  liveFuelLocateFails++;
  return 0;
}

function verifyLiveFuel() {
  if (!liveFuelAddr || !mem || !fuelPacket.size) return false;
  const a = u8();
  if (liveFuelAddr + fuelPacketCount * 6 > a.length) return false;
  const present = [...fuelPacket.values()]
    .filter(r => r.id < fuelPacketCount && r.count > 0)
    .sort((a, b) => b.seen - a.seen)
    .slice(0, 5);
  if (present.length < 2) return true;
  let checked = 0, ok = 0;
  for (const p of present) {
    const off = liveFuelAddr + p.id * 6;
    // Present 0x42 records are moving/airborne, so the live sim can be a
    // frame or two ahead of the packet. Use a loose gate here; a wrong base
    // still fails the field/majority checks below.
    const res = liveFuelProbeResult(a, off, p, 3000, 600);
    if (res === 'invalid') return false;
    checked++;
    if (res === 'present') ok++;
    else if (OPT.debug) {
      const x = a[off] | (a[off + 1] << 8);
      const y = a[off + 2] | (a[off + 3] << 8);
      const z = a[off + 4] | (a[off + 5] << 8);
      log('live fuel probe mismatch', p.id, 'packet', p.x, p.y, p.z,
        'live', x, y, z, 'base', '0x' + liveFuelAddr.toString(16));
    }
  }
  return ok >= Math.max(2, Math.ceil(checked * 0.6));
}

function verifyFuelBase() {
  if (!fuelAddr || !mem || !fuelPacketCount) return false;
  const a = u8();
  if (fuelAddr + fuelPacketCount * 7 > a.length) return false;
  // The 7-byte table holds start positions, so it cannot be verified against
  // moving packet positions. Check its structure instead: a contiguous block
  // of small present/count bytes and in-field start coordinates. This keeps
  // table fallback alive after fuel moves while still detecting a stale base.
  const ids = [];
  const probe = Math.min(fuelPacketCount, 64);
  for (let i = 0; i < probe; i++) ids.push(i);
  for (const id of [fuelPacketCount - 1, Math.floor(fuelPacketCount / 2),
    Math.floor(fuelPacketCount / 3), Math.floor(fuelPacketCount * 2 / 3)]) {
    if (id >= 0 && id < fuelPacketCount && !ids.includes(id)) ids.push(id);
  }
  for (const id of ids) {
    const off = fuelAddr + id * 7;
    const present = a[off];
    if (present > 32) return false;
    if (!present) continue;
    const x = ((a[off + 1] | (a[off + 2] << 8)) - 0x8000) / 4096;
    const y = ((a[off + 3] | (a[off + 4] << 8)) - 0x8000) / 4096;
    const z = a[off + 5] | (a[off + 6] << 8);
    if (!inField(x, y) || z < 28000 || z > 50000) return false;
  }
  return true;
}

function fuelBaseAllZero() {
  if (!fuelAddr || !mem || !fuelPacketCount) return false;
  const a = u8();
  for (let id = 0; id < fuelPacketCount; id++) {
    const off = fuelAddr + id * 7;
    if (off + 7 > a.length || a[off] !== 0) return false;
  }
  return true;
}

function scanFuelRun() {
  if (!mem) return 0;
  const count = fuelPacketCount;
  if (!count) return 0;
  const a = u8();
  const deadline = Date.now() + 1000;
  const presentPackets = [...fuelPacket.values()]
    .filter(r => r.count > 0)
    .sort((a, b) => b.seen - a.seen);
  const packetHasPresent = presentPackets.length > 0;
  if (count < 3) {
    // Tiny matches have no long run to anchor on, so match every packet
    // record (x/y/z and present) exactly. This is stronger than the
    // single-hit packet locator.
    const probes = [...fuelPacket.values()].filter(r => r.id < count);
    if (probes.length < count) return 0;
    const lim = a.length - count * 7;
    const start = (fuelScanCursor >= 0x10000 && fuelScanCursor <= lim) ? fuelScanCursor : 0x10000;
    for (let i = start; i <= lim; i++) {
      if ((i & 0xfff) === 0 && Date.now() > deadline) {
        fuelScanCursor = i;
        log('tiny fuel scan timed out; resuming at', '0x' + i.toString(16));
        return 0;
      }
      let ok = true, presentMatches = 0;
      for (const p of probes) {
        const res = fuelProbeResult(a, i + p.id * 7, p, 3);
        if (res === 'invalid' || res === 'mismatch') { ok = false; break; }
        if (res === 'present') presentMatches++;
      }
      if (ok && (presentMatches >= 1 || !packetHasPresent)) {
        fuelAddr = i;
        fuelSource = 'scan';
        fuelVerified = true;
        fuelScanCursor = 0x10000;
        fuelLocateFails = 0;
        log('fuel array (tiny scan) at', '0x' + i.toString(16), 'count', count);
        return i;
      }
    }
    fuelScanCursor = 0x10000;
    return 0;
  }
  const probe = Math.min(count, 64);
  const lim = a.length - probe * 7;
  const spread = count > probe
    ? [...new Set([count - 1, Math.floor(count / 2), Math.floor(count / 3), Math.floor(count * 2 / 3), 8, 16, 32, 63])]
      .filter(j => j >= probe && j < count)
    : [];
  const start = (fuelScanCursor >= 0x10000 && fuelScanCursor <= lim) ? fuelScanCursor : 0x10000;
  for (let i = start; i <= lim; i++) {
    if ((i & 0xfff) === 0 && Date.now() > deadline) {
      fuelScanCursor = i;
      log('fuel scan timed out; resuming at', '0x' + i.toString(16));
      return 0;
    }
    let ok = true;
    for (let j = 0; j < probe; j++) {
      if (!validFuelRecord(a, i + j * 7)) { ok = false; break; }
    }
    if (!ok) continue;
    let anchorOk = false;
    if (packetHasPresent) {
      for (const anchor of presentPackets.slice(0, 3)) {
        if (fuelProbeResult(a, i + anchor.id * 7, anchor, 6) === 'present') {
          anchorOk = true;
          break;
        }
      }
      if (!anchorOk) continue;
    }
    for (const j of spread) {
      if (!validFuelRecord(a, i + j * 7)) { ok = false; break; }
    }
    if (ok) {
      // Correlate with recent packet records so an older copy elsewhere in
      // the heap is not accepted as the live fuel array.
      const allProbes = [...fuelPacket.values()].filter(r => r.id < count)
        .sort((a, b) => b.seen - a.seen);
      const presentProbes = allProbes.filter(r => r.count > 0);
      const probes = (presentProbes.length ? presentProbes : allProbes).slice(0, 5);
      let matched = 0, presentMatches = 0;
      for (const p of probes) {
        const res = fuelProbeResult(a, i + p.id * 7, p, 6);
        if (res === 'absent') matched++;
        else if (res === 'present') { matched++; presentMatches++; }
      }
      if (probes.length && matched < Math.ceil(probes.length * 0.6)) continue;
      if (presentProbes.length && presentMatches === 0 && !anchorOk) continue;
      if (!presentProbes.length && matched !== probes.length) continue;
      fuelAddr = i;
      fuelSource = 'scan';
      fuelVerified = probes.length > 0;
      fuelScanCursor = 0x10000;
      fuelLocateFails = 0;
      log('fuel array (scan) at', '0x' + i.toString(16), 'count', count);
      return i;
    }
  }
  fuelScanCursor = 0x10000;
  return 0;
}

function findFuelArray() {
  if (!mem) return 0;
  if (![...fuelPacket.values()].some(r => r.count > 0)) return 0;
  if (fuelAddr) {
    if (verifyFuelBase()) return fuelAddr;
    log('fuel base moved; relocating');
    fuelAddr = 0;
    fuelSource = null;
  }
  if (fuelPacket.size && Date.now() - lastFuelLocate >= 0) {
    lastFuelLocate = Date.now();
    const b = locateFuelFromPacket();
    if (b) {
      fuelLocateFails = 0;
      fuelScanCursor = 0x10000;
      return b;
    }
    fuelLocateFails++;
    lastFuelLocate = Date.now() + (fuelLocateFails >= 4 ? 2000 : 500);
  }
  return scanFuelRun();
}

function maybeScanFuel() {
  if (!matchStarted || !mem) return;
  const now = Date.now();
  if (now - lastFuelScan <= 2000) return;
  lastFuelScan = now;
  if (!fuelAddr) findFuelArray();
  if (!FUEL_TABLE_ONLY && !liveFuelAddr) locateLiveFuelFromPacket();
}

function readFuel() {
  refreshFrame();
  if (!mem || !fuelPacketCount) return [];
  const a = u8();
  const count = fuelPacketCount;
  if (liveFuelAddr && liveFuelAddr + count * 6 > a.length) {
    log('live fuel base out of bounds; relocating');
    liveFuelAddr = 0;
    liveFuelSource = null;
    liveFuelVerified = false;
  }
  if (fuelAddr && fuelAddr + count * 7 > a.length) {
    fuelAddr = 0;
    fuelSource = null;
    fuelVerified = false;
    fuelZeroSince = 0;
    fuelScanCursor = 0x10000;
    lastFuelLocate = 0;
    fuelLocateFails = 0;
  }
  if (!liveFuelAddr && !fuelAddr) return [];
  const out = [];
  for (let i = 0; i < count; i++) {
    const p = fuelPacket.get(i);
    let present = false;
    let countVal = 0;
    let flags = 0, vx = 0, vy = 0, vz = 0;
    let havePos = false, x = 0, y = 0, z = 0;

    // Presence/count come from the 7-byte table and the packet. The table's
    // x/y/z are start positions; only use them when the live array is absent.
    if (fuelAddr) {
      const to = fuelAddr + i * 7;
      const tcount = a[to];
      if (tcount > 0) {
        present = true;
        countVal = tcount;
      }
    }
    if (p) {
      flags = p.flags;
      vx = (p.vx - 0x8000) / 4096;
      vy = (p.vy - 0x8000) / 4096;
      vz = (p.vz - 0x8000) / 4096;
      if (p.count > 0) {
        present = true;
        if (p.count > countVal) countVal = p.count;
      }
    }

    if (liveFuelAddr) {
      const lo = liveFuelAddr + i * 6;
      const lx = ((a[lo] | (a[lo + 1] << 8)) - 0x8000) / 4096;
      const ly = ((a[lo + 2] | (a[lo + 3] << 8)) - 0x8000) / 4096;
      const lz = ((a[lo + 4] | (a[lo + 5] << 8)) - 0x8000) / 4096 + 0.045;
      if (inField(lx, ly) && lz > -0.5 && lz < 5) {
        x = lx; y = ly; z = lz;
        havePos = true;
        // The live array is present for ground fuel even when the 0x42
        // packet only carries airborne records.
        if (!fuelAddr) {
          present = true;
          if (countVal < 1) countVal = 1;
        }
      }
    }
    if (!havePos && p && p.count > 0) {
      // Fall back to the packet position for airborne fuel.
      x = (p.x - 0x8000) / 4096;
      y = (p.y - 0x8000) / 4096;
      z = (p.z - 0x8000) / 4096;
      havePos = true;
    }
    if (!havePos && fuelAddr) {
      const to = fuelAddr + i * 7;
      x = ((a[to + 1] | (a[to + 2] << 8)) - 0x8000) / 4096;
      y = ((a[to + 3] | (a[to + 4] << 8)) - 0x8000) / 4096;
      z = ((a[to + 5] | (a[to + 6] << 8)) - 0x8000) / 4096 + 0.045;
      havePos = true;
    }
    if (present && !havePos && p) {
      x = (p.x - 0x8000) / 4096;
      y = (p.y - 0x8000) / 4096;
      z = (p.z - 0x8000) / 4096;
    }
    if (present && countVal < 1) countVal = 1;
    const fp = allianceVec(x, y);
    const fv = allianceVec(vx, vy);
    out.push({
      id: i,
      x: +fp.x.toFixed(4), y: +fp.y.toFixed(4), z: +z.toFixed(4),
      present,
      vx: +fv.x.toFixed(3), vy: +fv.y.toFixed(3), vz: +vz.toFixed(3),
      count: present ? countVal : 0, flags,
    });
  }
  return out;
}

const poseCache = new Map();
const poseMissUntil = new Map();
function findPose(name) {
  if (!mem || !name) return null;
  const nowMs = Date.now();
  if ((poseMissUntil.get(name) || 0) > nowMs) return null;
  const a = u8();
  const cached = poseCache.get(name);
  if (cached != null && cached > 0 && cached + 0x60 < a.length && a[cached - 1] === 1) {
    const nameBuf = Buffer.from(name, 'utf8');
    const nameLen = nameBuf.length;
    const cachedName = Buffer.from(a.buffer, a.byteOffset + cached, nameLen);
    if (!cachedName.equals(nameBuf) || a[cached + nameLen] !== 0) {
      poseCache.delete(name);
    } else {
    const x = f32(cached + 0x1b), y = f32(cached + 0x1f), z = f32(cached + 0x43);
    const heading = f32(cached + 0x23), turret = f32(cached + 0x3f), valid = f32(cached + 0x57);
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)
        && Number.isFinite(heading) && Number.isFinite(turret) && Math.abs(z) < 5
        && inField(x, y) && Math.abs(heading) <= 20 && Math.abs(turret) <= 20 && valid === 1) {
      poseMissUntil.delete(name);
      return { x, y, z, heading, turret, addr: cached,
        source: (cached >= PREDICTED_RENDER_BASE && cached < PREDICTED_RENDER_END)
          ? 'predicted' : 'acked' };
    }
    }
    poseCache.delete(name);
  }
  const buf = Buffer.from(a.buffer, a.byteOffset, a.byteLength);
  const needle = Buffer.from(name, 'utf8');
  const nameLen = needle.length;
  let pos = 0;
  const candidates = [];
  while (true) {
    const occ = buf.indexOf(needle, pos);
    if (occ < 0) break;
    pos = occ + 1;
    if (occ < 1 || occ + 0x60 >= a.length) continue;
    if (a[occ - 1] !== 1) continue;
    if (occ + nameLen >= a.length || a[occ + nameLen] !== 0) continue;
    const x = f32(occ + 0x1b);
    const y = f32(occ + 0x1f);
    const z = f32(occ + 0x43);
    const heading = f32(occ + 0x23);
    const turret = f32(occ + 0x3f);
    const valid = f32(occ + 0x57);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)
        || !Number.isFinite(heading) || !Number.isFinite(turret) || Math.abs(z) >= 5) continue;
    if (!inField(x, y)) continue;
    if (Math.abs(heading) > 20) continue;
    if (Math.abs(turret) > 20) continue;
    if (valid !== 1) continue;
    candidates.push({ x, y, z, heading, turret, addr: occ });
  }
  if (!candidates.length) {
    poseMissUntil.set(name, Date.now() + 1000);
    return null;
  }
  // The render/model heap region carries a higher-rate predicted copy.
  const predicted = candidates.filter(c => c.addr >= PREDICTED_RENDER_BASE
    && c.addr < PREDICTED_RENDER_END);
  const chosen = predicted.length
    ? predicted.sort((a, b) => b.addr - a.addr)[0]
    : candidates.sort((a, b) => a.addr - b.addr)[0];
  poseCache.set(name, chosen.addr);
  poseMissUntil.delete(name);
  return { ...chosen, source: predicted.length ? 'predicted' : 'acked' };
}

const lastPose = new Map();
const allianceByName = new Map();
const allianceSourceByName = new Map();

function normalizeAngle(a) {
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a < -Math.PI) a += 2 * Math.PI;
  return a;
}

function activeAlliance() {
  if (OPT.frameAlliance === 'r' || OPT.frameAlliance === 'R') OPT.frameAlliance = 'red';
  if (OPT.frameAlliance === 'b' || OPT.frameAlliance === 'B') OPT.frameAlliance = 'blue';
  if (OPT.frameAlliance === 'red' || OPT.frameAlliance === 'blue') return OPT.frameAlliance;
  if (ourAllianceCache) return ourAllianceCache;
  const p = findPose(OPT.username);
  if (p && Math.abs(p.x) > 0.05) {
    ourAllianceCache = p.x < 0 ? 'red' : 'blue';
    allianceByName.set(OPT.username, ourAllianceCache);
    allianceSourceByName.set(OPT.username, 'spawn');
  }
  return ourAllianceCache;
}

// Blue robots drive in a 180-degree-rotated control frame. By default the
// engine reports every position/heading/velocity in that same alliance frame,
// so identical bot logic works on both sides. --field-frame returns raw global
// coordinates instead.
function readIntake(addr) {
  if (!addr || !mem) return null;
  const a = u8();
  if (addr + 0x56 >= a.length) return null;
  return (a[addr + 0x56] & 0x40) !== 0;
}

function readHopper(addr) {
  if (!addr || !mem) return null;
  const a = u8();
  if (addr + 0x4e >= a.length) return null;
  const n = a[addr + 0x4b] | (a[addr + 0x4c] << 8) | (a[addr + 0x4d] << 16) | (a[addr + 0x4e] << 24);
  return n >= 0 && n <= 65535 ? n : null;
}

// Robot definitions are a sorted array of 0x384-byte records. The record
// starts with the u32 robot id and carries hopper capacity at +0x34 (a u32).
// Find it by id once and cache it; a sanity check on the neighboring stats
// avoids matching the id in unrelated data.
const robotCapacityCache = new Map();
function readRobotCapacity(robotId, robotClass = 0) {
  if (!mem || !robotId) return null;
  const cacheKey = `${robotId}:${robotClass}`;
  if (robotCapacityCache.has(cacheKey)) return robotCapacityCache.get(cacheKey);
  const a = u8();
  const buf = Buffer.from(a.buffer, a.byteOffset, a.byteLength);
  const pat = Buffer.alloc(4);
  pat.writeUInt32LE(robotId, 0);
  const hits = [];
  let pos = 0;
  while (true) {
    const addr = buf.indexOf(pat, pos);
    if (addr < 0) break;
    pos = addr + 1;
    if (addr < 0x10000 || addr + 0x40 > a.length) continue;
    hits.push(addr);
  }
  // The robot definition array lives in the 0x400000..0x420000 heap region
  // for these builds (shifted by MEM_SHIFT); other copies can be packet
  // buffers or unrelated data.
  const defBase = 0x400000 + MEM_SHIFT;
  const defEnd = 0x420000 + MEM_SHIFT;
  const ordered = hits.filter(x => x >= defBase && x < defEnd)
    .concat(hits.filter(x => x < defBase || x >= defEnd));
  const valid = [];
  for (const addr of ordered) {
    const cap = buf.readUInt32LE(addr + 0x34);
    if (cap > 600) continue;
    const fire = f32(addr + 0x38);
    const move = f32(addr + 0x3c);
    if (!(fire >= 0 && fire <= 200) || !(move >= 0 && move <= 10)) continue;
    valid.push({ addr, cap });
  }
  if (!valid.length) {
    robotCapacityCache.set(cacheKey, null);
    return null;
  }
  // The 0x06 class byte selects the robot variant: 0/1 = first record,
  // 2/3 = second (e.g. 2910 V2 = 50, 359 = 55), and so on.
  const variant = Math.min(Math.max(0, Math.floor((Number(robotClass) || 0) / 2)),
    valid.length - 1);
  const found = valid[variant];
  robotCapacityCache.set(cacheKey, found.cap);
  log('robot capacity', robotId, 'class', robotClass, 'variant', variant,
    found.cap, 'at 0x' + found.addr.toString(16));
  return found.cap;
}

let frameBlue = false;
function refreshFrame() {
  const alliance = activeAlliance();
  frameBlue = !OPT.fieldFrame && alliance === 'blue';
  return frameBlue;
}

function inAllianceFrame() {
  return frameBlue;
}

function allianceVec(x, y) {
  return inAllianceFrame() ? { x: -x, y: -y } : { x, y };
}

function allianceHeading(h) {
  return inAllianceFrame() ? normalizeAngle(h + Math.PI) : h;
}

function readRobots() {
  refreshFrame();
  const out = [];
  for (const name of roomNames) {
    let p = findPose(name);
    const now = Date.now() / 1000;
    const prev = lastPose.get(name);
    if (!p) {
      if (!prev || now - prev.t > 2) continue;
      // keep the last known pose for a frame instead of dropping a robot
      const alliance = allianceByName.get(name) || (prev.x < 0 ? 'red' : 'blue');
      const sp = allianceVec(prev.x, prev.y);
      out.push({
        name, is_me: name === OPT.username, alliance,
        alliance_source: allianceSourceByName.get(name) || 'spawn', stale: true,
        pose_source: 'stale',
        x: +sp.x.toFixed(4), y: +sp.y.toFixed(4), z: +prev.z.toFixed(4),
        heading: +allianceHeading(prev.heading).toFixed(4),
        turret_heading: +allianceHeading(prev.turret ?? prev.heading).toFixed(4),
        vx: 0, vy: 0, vz: 0, yawRate: 0,
        hopper_fuel: prev.hopper_fuel ?? null,
        intake_active: prev.intake_active ?? null,
      });
      continue;
    }
    let vx = 0, vy = 0, vz = 0, yawRate = 0;
    if (prev && now > prev.t + 0.01) {
      const dt = now - prev.t;
      vx = (p.x - prev.x) / dt;
      vy = (p.y - prev.y) / dt;
      vz = (p.z - prev.z) / dt;
      let dh = p.heading - prev.heading;
      while (dh > Math.PI) dh -= 2 * Math.PI;
      while (dh < -Math.PI) dh += 2 * Math.PI;
      yawRate = dh / dt;
    }
    const hopperFuel = readHopper(p.addr);
    const intakeActive = readIntake(p.addr);
    lastPose.set(name, { t: now, x: p.x, y: p.y, z: p.z, heading: p.heading, turret: p.turret,
      hopper_fuel: hopperFuel, intake_active: intakeActive });
    let alliance = allianceByName.get(name);
    if (!alliance) {
      // Fallback only: spawn side when no 0x06 seat record is available.
      alliance = p.x < 0 ? 'red' : 'blue';
      allianceByName.set(name, alliance);
      allianceSourceByName.set(name, 'spawn');
    }
    const op = allianceVec(p.x, p.y);
    const ov = allianceVec(vx, vy);
    out.push({
      name, is_me: name === OPT.username, alliance,
      alliance_source: allianceSourceByName.get(name) || 'spawn',
      pose_source: p.source || 'unknown',
      x: +op.x.toFixed(4), y: +op.y.toFixed(4), z: +p.z.toFixed(4),
      heading: +allianceHeading(p.heading).toFixed(4),
      turret_heading: +allianceHeading(p.turret).toFixed(4),
      vx: +ov.x.toFixed(3), vy: +ov.y.toFixed(3),
      vz: +vz.toFixed(3), yawRate: +yawRate.toFixed(3),
      hopper_fuel: hopperFuel,
      intake_active: intakeActive,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// automatic referee (client-side wasm)
// ---------------------------------------------------------------------------
// The wasm simulation owns the automatic referee. It keeps a 16-slot log of
// 8-byte entries (`f32 clock`, packed `u32`) plus per-team minor/major
// counters just before the log. See docs/FOULS.md.
const FOUL_RULES = { 1: 'G403', 2: 'G418', 3: 'G420' };
let foulAddr = 0;
let foulNextScan = 0;
let foulEmitted = new Set();
let foulScanFails = 0;
let lastPinPhase = '';

function foulDecode(code) {
  return {
    severity: (code & 0x1) ? 'major' : 'minor',
    robot_index: (code >>> 8) & 0xff,
    rule: FOUL_RULES[(code >>> 16) & 0xff] || null,
  };
}

function readFoulsAt(base) {
  const a = u8();
  if (!(base >= 0x60) || base + 0x84 > a.length) return null;
  const buf = Buffer.from(a.buffer, a.byteOffset, a.byteLength);
  const count = buf.readUInt32LE(base + 0x80);
  if (count > 16) return null;
  const events = [];
  for (let i = 0; i < count; i++) {
    const o = base + i * 8;
    const clock = buf.readFloatLE(o);
    const code = buf.readUInt32LE(o + 4);
    if (!Number.isFinite(clock) || clock < -5 || clock > 170) return null;
    if ((code >>> 24) !== 0x01) return null;
    const severity = code & 0xff;
    const robot = (code >>> 8) & 0xff;
    const d = foulDecode(code);
    if (severity > 1 || robot > 5 || !d.rule) return null;
    events.push({
      clock: +clock.toFixed(3), rule: d.rule,
      severity: d.severity, robot_index: d.robot_index,
    });
  }
  // Chronological (newest last), even if a full 16-slot log has rotated.
  events.sort((x, y) => y.clock - x.clock);
  const blueMinor = buf.readUInt32LE(base - 0x5C);
  const redMinor = buf.readUInt32LE(base - 0x58);
  const blueMajor = buf.readUInt32LE(base - 0x54);
  const redMajor = buf.readUInt32LE(base - 0x50);
  const counters = [blueMinor, redMinor, blueMajor, redMajor];
  if (counters.some(v => v > 999)) return null;
  // The counters are cumulative; the log only keeps the most recent 16 calls,
  // so the counters may exceed the slot count. Do not require equality here.
  if (blueMinor + redMinor + blueMajor + redMajor < count) return null;
  return {
    base, count, events,
    red: { minor: redMinor, major: redMajor },
    blue: { minor: blueMinor, major: blueMajor },
  };
}

function scanFouls() {
  const a = u8();
  const buf = Buffer.from(a.buffer, a.byteOffset, a.byteLength);
  for (let base = 0x10000; base + 0x84 <= a.length; base += 4) {
    const count = buf.readUInt32LE(base + 0x80);
    if (count < 1 || count > 16) continue;
    const found = readFoulsAt(base);
    if (found) return found;
  }
  return null;
}

function readFouls() {
  if (!mem) return null;
  if (foulAddr) {
    const cached = readFoulsAt(foulAddr);
    if (cached) return cached;
    foulAddr = 0;
  }
  const now = Date.now();
  if (now < foulNextScan) return null;
  // Keep the first-call latency low; a full scan is only a few ms.
  foulNextScan = now + (foulScanFails >= 10 ? 3000 : 1500);
  const found = scanFouls();
  if (found) {
    foulScanFails = 0;
    foulAddr = found.base;
    log('foul log at 0x' + found.base.toString(16), 'count', found.count);
  } else {
    foulScanFails++;
  }
  return found;
}

function foulSeat(index) {
  return roomSeats.find(s => Number(s.seat) === Number(index)) || null;
}

function emitFoul(e, seq) {
  const seat = foulSeat(e.robot_index);
  emit({
    type: 'foul', seq,
    t: Date.now() / 1000,
    clock: e.clock,
    rule: e.rule,
    severity: e.severity,
    robot_index: e.robot_index,
    name: seat ? seat.name : null,
    team_id: seat ? seat.robot_id : null,
    alliance: seat ? seat.alliance : null,
  });
}

function foulKey(e) {
  return `${e.clock}:${e.rule}:${e.severity}:${e.robot_index}`;
}

function emitFouls(fouls, seq) {
  if (!fouls) return;
  // Emit every call not seen before. Keys are retained across matches, so a
  // new match does not replay the old log, while a mid-match join still
  // replays the calls already in it. A full 16-slot log that overwrites the
  // oldest slot, and multiple calls between ticks, are both covered.
  for (const e of fouls.events) {
    const k = foulKey(e);
    if (foulEmitted.has(k)) continue;
    foulEmitted.add(k);
    emitFoul(e, seq);
  }
  // Keep the dedup set bounded over a long session.
  if (foulEmitted.size > 256) {
    foulEmitted = new Set([...foulEmitted].slice(-128));
  }
}

// ---------------------------------------------------------------------------
// pin timer
// ---------------------------------------------------------------------------
// The live ring is the game's per-robot pin timer in the robot record:
//   name +0x00 (24 bytes), robot id +0x18, timers +0x38/+0x60/+0x68/+0x74.
// The pinner's record carries the running timer and every client has it, so
// the ring is visible to the pinner, victim, and spectators. Read it instead
// of guessing from center distance. See docs/FOULS.md.
const PIN_PERIOD = 3.0;
// The per-pin 3 s countdown that drives the ring. It resets to 3.0 while the
// pin is active, drains at 1.0/s, and stops at 0 on release. Its absolute BSS
// address is build-specific: 0x27094C in b654373, shifted by MEM_SHIFT in
// newer builds (0x27154C in 2fc795a). Unknown builds report no countdown.
const PIN_COUNTDOWN_BASE = 0x27094C;
const PIN_COUNTDOWN_ADDR = PIN_COUNTDOWN_BASE + MEM_SHIFT;
const PIN_COUNTDOWN_BUILDS = new Set(Object.keys(BUILD_MEM_SHIFT));
const pinRecordCache = new Map();
const pinRecordMiss = new Map();
const pinPrev = new Map();

function validPinRecord(t38, t60, t68, t74) {
  return [t38, t60, t68, t74].every(Number.isFinite)
    && t38 >= -1 && t38 <= 200
    && t68 >= -1 && t68 <= 200
    && t74 >= -1 && t74 <= 200;
}

function pinCountdown() {
  if (!mem) return null;
  if (!buildHash || !PIN_COUNTDOWN_BUILDS.has(buildHash)) return null;
  if (PIN_COUNTDOWN_ADDR + 4 > mem.buffer.byteLength) return null;
  const v = f32(PIN_COUNTDOWN_ADDR);
  if (!Number.isFinite(v) || v < -0.01 || v > PIN_PERIOD + 0.01) return null;
  return v;
}

function pinRecord(name, robotId) {
  if (!mem || !name) return null;
  const nameBuf = Buffer.from(name, 'utf8');
  // The record name field is 24 bytes; reject names that would overlap the id.
  if (!nameBuf.length || nameBuf.length > 23) return null;
  const a = u8();
  const cached = pinRecordCache.get(name);
  if (cached && cached + 0x80 < a.length) {
    const nm = Buffer.from(a.buffer, a.byteOffset + cached, nameBuf.length);
    const id = u16(cached + 0x18);
    if (nm.equals(nameBuf) && a[cached + nameBuf.length] === 0
        && id !== 0 && (!robotId || id === robotId)) {
      const t38 = f32(cached + 0x38), t60 = f32(cached + 0x60);
      const t68 = f32(cached + 0x68), t74 = f32(cached + 0x74);
      if (validPinRecord(t38, t60, t68, t74)) {
        return { addr: cached, t38, t60, t68, t74 };
      }
    }
    pinRecordCache.delete(name);
  }
  const missUntil = pinRecordMiss.get(name) || 0;
  if (Date.now() < missUntil) return null;
  const buf = Buffer.from(a.buffer, a.byteOffset, a.byteLength);
  let pos = 0;
  while (true) {
    const i = buf.indexOf(nameBuf, pos);
    if (i < 0) break;
    pos = i + 1;
    if (i % 4 !== 0 || i + 0x80 >= a.length) continue;
    if (buf[i + nameBuf.length] !== 0) continue;
    const id = u16(i + 0x18);
    if (id === 0 || (robotId && id !== robotId)) continue;
    const t38 = f32(i + 0x38), t60 = f32(i + 0x60);
    const t68 = f32(i + 0x68), t74 = f32(i + 0x74);
    if (!validPinRecord(t38, t60, t68, t74)) continue;
    pinRecordCache.set(name, i);
    pinRecordMiss.delete(name);
    return { addr: i, t38, t60, t68, t74 };
  }
  pinRecordMiss.set(name, Date.now() + 1000);
  return null;
}

function pinTimersFor(name) {
  const seat = roomSeats.find(s => s.name === name);
  const rec = pinRecord(name, seat ? seat.robot_id : 0);
  return rec ? { t68: Math.max(0, rec.t68), t74: Math.max(0, rec.t74) } : { t68: 0, t74: 0 };
}

function updatePin(robots, active) {
  if (!active || robots.length < 2) return null;
  // Use the closest opposing pair, then pick the pinner from the record
  // timers. Selecting by the largest cumulative timer keeps a stale pinner
  // selected after release, so pair first.
  // Prefer a pair whose held +0x74 timer is actually advancing; that is the
  // live pin. Fall back to the closest opposing pair that has any timer, so a
  // closer zero-timer pair cannot hide a farther pin. A stale pair whose
  // +0x74 is held does not outrank a new pin whose +0x74 is rising.
  const timersByName = new Map();
  for (const r of robots) timersByName.set(r.name, pinTimersFor(r.name));
  const advance = (name, t) => {
    const p = pinPrev.get(name);
    return p ? Math.max(0, t.t74 - p.t74) : 0;
  };
  let best = null;
  let fallback = null;
  for (let i = 0; i < robots.length; i++) {
    for (let j = i + 1; j < robots.length; j++) {
      const a = robots[i], b = robots[j];
      if (!a.alliance || !b.alliance || a.alliance === b.alliance) continue;
      const ta = timersByName.get(a.name);
      const tb = timersByName.get(b.name);
      if (Math.max(ta.t68, tb.t68, ta.t74, tb.t74) <= 0.02) continue;
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      const cand = { a, b, d, ta, tb };
      const adv = advance(a.name, ta) + advance(b.name, tb);
      if (adv > 0.002) {
        if (!best || d < best.d) best = cand;
      } else if (!fallback || d < fallback.d) {
        fallback = cand;
      }
    }
  }
  const pair = best || fallback;
  for (const [name, t] of timersByName) pinPrev.set(name, t);
  if (!pair) return null;
  const aBetter = pair.ta.t68 > pair.tb.t68
    || (pair.ta.t68 === pair.tb.t68 && pair.ta.t74 >= pair.tb.t74);
  const pinner = aBetter ? pair.a : pair.b;
  const victim = pinner === pair.a ? pair.b : pair.a;
  const pinnerT = pinner === pair.a ? pair.ta : pair.tb;
  const seconds = pinnerT.t68;
  const pending = pinnerT.t74;
  const cd = pinCountdown();
  // The ring is visible only while the countdown has not drained out. If the
  // countdown is unavailable, do not claim the ring is live.
  const ringActive = cd == null ? false : cd > 0.01;
  // "active" here means the ring/pin episode is live, not that the robots are
  // necessarily touching. Foul assessment is contact-gated.
  const state = cd == null ? 'unknown'
    : (ringActive ? 'active' : (pending > 0.01 ? 'pending' : 'inactive'));
  const seat = roomSeats.find(s => s.name === victim.name);
  const next = PIN_PERIOD - (pinnerT.t68 % PIN_PERIOD);
  const raw = Object.create(null);
  for (const r of [pair.a, pair.b]) {
    const rs = roomSeats.find(s => s.name === r.name);
    const rec = pinRecord(r.name, rs ? rs.robot_id : 0);
    if (rec) {
      raw[r.name] = {
        t38: +rec.t38.toFixed(3), t60: +rec.t60.toFixed(3),
        t68: +rec.t68.toFixed(3), t74: +rec.t74.toFixed(3),
      };
    }
  }
  return {
    active: ringActive,
    state,
    // Held pin timer (+0x74): it does not drain on release, so re-pinning
    // resumes from this value and the next interval arrives sooner.
    pending_seconds: +pinnerT.t74.toFixed(2),
    seconds: +pinnerT.t68.toFixed(2),
    countdown: cd == null ? null : +cd.toFixed(2),
    fill: cd == null ? null : +(PIN_PERIOD - cd).toFixed(2),
    // 3 s interval boundary of the cumulative timer. This is NOT a guaranteed
    // foul: the auto-referee only assesses a foul while the robots are in
    // active contact. See the contact-gating note in docs/FOULS.md.
    next_interval_in: +next.toFixed(2),
    intervals: Math.floor(pinnerT.t68 / PIN_PERIOD),
    distance: +pair.d.toFixed(2),
    robot: victim.name,
    team_id: seat ? seat.robot_id : null,
    alliance: victim.alliance,
    timers: Object.assign(Object.create(null), {
      [pair.a.name]: +pair.ta.t68.toFixed(2),
      [pair.b.name]: +pair.tb.t68.toFixed(2),
    }),
    raw,
  };
}

// ---------------------------------------------------------------------------
// UI flow
// ---------------------------------------------------------------------------

function writeFrame(kind, frameSeq, payload) {
  const h = Buffer.alloc(16);
  BIN_MAGIC.copy(h, 0);
  h[4] = 1;                 // framing version
  h[5] = kind;              // 1 = JSON, 2 = packed fuel
  h.writeUInt16LE(0, 6);
  h.writeUInt32LE(payload.length, 8);
  h.writeUInt32LE(frameSeq >>> 0, 12);
  process.stdout.write(Buffer.concat([h, payload]));
}
function emit(obj) {
  if (!OPT.binary) { process.stdout.write(JSON.stringify(obj) + '\n'); return; }
  writeFrame(1, Number(obj.seq) || 0, Buffer.from(JSON.stringify(obj)));
}
function emitFuelBinary(fuel, frameSeq) {
  const count = fuel.length;
  const payload = Buffer.alloc(8 + count * 7);
  payload.writeUInt16LE(count, 0);
  payload.writeUInt16LE(7, 2);
  payload.writeUInt32LE(0, 4);
  for (let i = 0; i < count; i++) {
    const f = fuel[i];
    const off = 8 + i * 7;
    const q = (v) => Number.isFinite(v)
      ? Math.max(0, Math.min(0xffff, Math.round(v * 4096) + 0x8000))
      : 0x8000;
    payload[off] = f.present ? 1 : 0;
    payload.writeUInt16LE(q(f.x), off + 1);
    payload.writeUInt16LE(q(f.y), off + 3);
    payload.writeUInt16LE(q(f.z - 0.045), off + 5);
  }
  writeFrame(2, frameSeq, payload);
}

let trustedBuild = null;
try {
  trustedBuild = JSON.parse(fs.readFileSync(path.join(__dirname, 'trusted_build.json'), 'utf8'));
} catch {}
if (!OPT.noBuildCheck) {
  if (!trustedBuild) {
    log('build pin failed: engine/trusted_build.json is missing');
    process.exit(3);
  }
  if (buildHash !== trustedBuild.build) {
    log('build pin failed: assets are', buildHash, 'but the trusted build is', trustedBuild.build);
    emit({ type: 'error', error: 'untrusted_build', cached: buildHash, trusted: trustedBuild.build });
    setTimeout(() => process.exit(3), 100);
  }
  for (const [file, expected] of Object.entries(trustedBuild.files || {})) {
    if (!buildMeta || !buildMeta.files || buildMeta.files[file] !== expected) {
      log('build pin failed: build.json hash for', file, 'does not match the trusted pin');
      emit({ type: 'error', error: 'untrusted_build_asset', file });
      setTimeout(() => process.exit(3), 100);
    }
  }
}
if (!buildHash && !OPT.noBuildCheck) {
  log('build pin failed: no build hash in', BUILD_FILE, '(run node prepare.mjs or pass --no-build-check)');
  process.exit(3);
}
if (buildMeta && buildMeta.files) {
  for (const [file, expected] of Object.entries(buildMeta.files)) {
    try {
      const actual = crypto.createHash('sha256').update(fs.readFileSync(path.join(ASSET_DIR, file))).digest('hex');
      if (actual !== expected) {
        log('build pin failed: hash mismatch for', file, 'expected', expected, 'got', actual);
        emit({ type: 'error', error: 'asset_hash_mismatch', file });
        setTimeout(() => process.exit(3), 100);
      }
    } catch (e) {
      log('build pin failed: cannot hash', file, String(e));
      process.exit(3);
    }
  }
}
if (OPT.expectBuild) {
  if (!buildHash) {
    log('build pin failed: assets have no build.json; expected', OPT.expectBuild);
    process.exit(3);
  }
  if (buildHash !== OPT.expectBuild) {
    log('build pin failed: assets are', buildHash, 'but --expect-build is', OPT.expectBuild);
    process.exit(3);
  }
}
if (!OPT.noBuildCheck) {
  const origin = OPT.server ? `http://${OPT.server}/` : 'https://rebuildsim.com/';
  nativeFetch(origin, { redirect: 'follow', signal: AbortSignal.timeout(10000) })
    .then((r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.text();
    })
    .then((html) => {
      const m = html.match(/BUILD\s*=\s*["']([0-9a-f]+)["']/);
      if (!m) {
        if (OPT.server) {
          log('build check: no BUILD on local server; continuing (--server)');
          emit({ type: 'build', build: buildHash, server_build: null, ok: true, skipped: true });
          bootGame();
          return;
        }
        throw new Error('BUILD hash not found');
      }
      const live = m[1];
      if (live !== buildHash) {
        log('build drift: assets are', buildHash, 'but server is', live, '- run node prepare.mjs');
        emit({ type: 'error', error: 'build_drift', cached: buildHash, server: live });
        setTimeout(() => process.exit(3), 100);
        return;
      }
      emit({ type: 'build', build: buildHash, server_build: live, ok: true });
      log('build check ok', live);
      bootGame();
    })
    .catch((e) => {
      log('build check failed:', String(e));
      if (OPT.server) {
        emit({ type: 'build', build: buildHash, server_build: null, ok: true, skipped: true });
        bootGame();
        return;
      }
      emit({ type: 'error', error: 'build_check_failed', detail: String(e) });
      setTimeout(() => process.exit(3), 100);
    });
}
setInterval(() => emit({ type: 'heartbeat', t: Date.now() / 1000, ws_open: wsOpen, ws_closed: wsClosed }), 1000);
if (OPT.noBuildCheck) setTimeout(() => bootGame(), 0);


function key(type, keyName, code, keyCode) {
  const e = ev(type, { key: keyName, code, keyCode, which: keyCode, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, repeat: false });
  globalThis.window.dispatchEvent(e);
  return e;
}
function tapKey(keyName, code, keyCode) { key('keydown', keyName, code, keyCode); setTimeout(() => key('keyup', keyName, code, keyCode), 40); }
function mouse(type, x, y, button = 0, buttons = 1) {
  const e = ev(type, { clientX: x, clientY: y, pageX: x, pageY: y, screenX: x, screenY: y, x, y, button, buttons, movementX: 0, movementY: 0 });
  canvas.dispatchEvent(e);
  globalThis.window.dispatchEvent(e);
}
function click(x, y) {
  const gen = uiGeneration;
  mouse('mousemove', x, y, 0, 0);
  setTimeout(() => { if (gen === uiGeneration) mouse('mousedown', x, y, 0, 1); }, 50);
  // Always release: a canceled click must not leave the game with a held button.
  setTimeout(() => mouse('mouseup', x, y, 0, 0), 100);
}
globalThis.__ctl = { key, tapKey, mouse, click, canvas, Module, getMem: () => mem, wslog, chat: queueChat };

function refreshPad() {
  try {
    const e = ev('gamepadconnected', { gamepad: pad });
    globalThis.window.dispatchEvent(e);
  } catch (e) { log('refreshPad error', String(e)); }
}


const KEY = {
  w: ['w', 'KeyW', 87], s: ['s', 'KeyS', 83], a: ['a', 'KeyA', 65], d: ['d', 'KeyD', 68],
  j: ['j', 'KeyJ', 74], l: ['l', 'KeyL', 76],
  shift: ['Shift', 'ShiftLeft', 16], k: ['k', 'KeyK', 75], space: [' ', 'Space', 32],
};
const keyState = {};
function setKey(name, on) {
  if (!!keyState[name] === !!on) return;
  keyState[name] = !!on;
  const [key, code, keyCode] = KEY[name];
  globalThis.__ctl.key(on ? 'keydown' : 'keyup', key, code, keyCode);
}
function applyInput(cmd) {
  const x = Number(cmd.x) || 0, y = Number(cmd.y) || 0, r = Number(cmd.rotate) || 0;
  if (OPT.gamepad) {
    const clamp = (v) => Math.max(-1, Math.min(1, v));
    pad.axes[0] = clamp(x);
    pad.axes[1] = -clamp(y);
    pad.axes[2] = clamp(r);
    pad.axes[3] = 0;
    pad.axes[4] = cmd.intake ? 1 : 0;
    pad.axes[5] = cmd.shoot ? 1 : 0;
    const setBtn = (i, on) => { pad.buttons[i].pressed = !!on; pad.buttons[i].value = on ? 1 : 0; };
    setBtn(6, cmd.intake);   // LT
    setBtn(7, cmd.shoot);    // RT
    setBtn(4, cmd.outtake);  // LB
    pad.timestamp = performance.now();
    refreshPad();
    return;
  }
  setKey('w', y > 0.15); setKey('s', y < -0.15);
  setKey('d', x > 0.15); setKey('a', x < -0.15);
  setKey('l', r > 0.15); setKey('j', r < -0.15);
  setKey('shift', !!cmd.intake);
  setKey('k', !!cmd.outtake);
  setKey('space', !!cmd.shoot);
}

function releaseInputs() {
  try {
    for (const name of Object.keys(KEY)) setKey(name, false);
    for (const b of pad.buttons) { b.pressed = false; b.value = 0; b.touched = false; }
    pad.axes.fill(0);
    pad.timestamp = performance.now();
    refreshPad();
  } catch (e) { log('releaseInputs error', String(e)); }
}

function tapBox(index, x, y, text) {
  try {
    Module.ccall('rb_tap_text_box', null, ['number', 'number', 'number'], [index, x, y]);
    if (text != null) {
      Module.ccall('rb_type_erase', null, ['number'], [64]);
      Module.ccall('rb_type_text', null, ['string'], [String(text)]);
    }
  } catch (e) { log('text box error', String(e)); }
}

function cancelReadyClick() {
  readyClickPending = false;
  if (readyClickTimer) {
    clearTimeout(readyClickTimer);
    uiTimers.delete(readyClickTimer);
    readyClickTimer = null;
  }
}

function readyIfNeeded(force = false) {
  if (NO_PLAY_SLOT || slotPending() || matchStarted || uiBusy || resultsPending
      || readyClickPending || robotSelecting) return;
  const seat = roomSeats.find(s => s.name === OPT.username);
  if (!seat || seat.ready !== false) return;
  if (OPT.robot != null && seat.robot_id !== OPT.robot && robotSelectFails < 3) return;
  if (!force && Date.now() - lastReadyClickAt < 4000) return;
  readyClickPending = true;
  const scheduledAt = Date.now();
  readyClickTimer = uiLater(() => {
    readyClickTimer = null;
    readyClickPending = false;
    if (lastReadyClickAt > scheduledAt) return;
    const cur = roomSeats.find(s => s.name === OPT.username);
    if (cur && cur.ready === false && !matchStarted && !uiBusy) {
      lastReadyClickAt = Date.now();
      readyClicked = true;
      globalThis.__ctl.click(646, 688);
    } else if (uiBusy) {
      lastReadyClickAt = 0;
    }
  }, 300);
}

function returnToRoom() {
  const saved = lastRoom06;
  resetMatchState(false);
  if (saved) applyRoom06(saved, true);
  emitRoom();
}

function clickStartWhenReady(attempt = 0, force = false) {
  if (NO_PLAY_SLOT || slotPending() || !host || resultsPending || flow.match
      || matchStarted || robotSelecting) {
    startClicked = false;
    return;
  }
  const ourSeat = roomSeats.find(s => s.name === OPT.username);
  if (OPT.robot != null && ourSeat && ourSeat.robot_id !== OPT.robot
      && robotSelectFails < 3) {
    startClicked = false;
    return;
  }
  if (!force && !OPT.start) return;
  if (uiBusy) {
    uiLater(() => clickStartWhenReady(attempt, force), 500);
    return;
  }
  const allReady = roomSeats.length > 0 && roomSeats.every(s => s.ready === true);
  if (allReady) {
    globalThis.__ctl.click(1150, 688);
    startClicks++;
    if (startClicks < 3) {
      uiLater(() => {
        if (!flow.match) clickStartWhenReady(0, force);
      }, 5000);
    } else {
      uiLater(() => {
        if (!flow.match) {
          log('start click not observed after retries');
          emit({ type: 'error', error: 'not_all_ready', detail: 'start not observed' });
          startClicked = false;
          startClicks = 0;
        }
      }, 5000);
    }
    return;
  }
  if (attempt >= 24) {
    const notReady = roomSeats.filter(s => s.ready !== true).map(s => s.name);
    log('start blocked; seats not ready:', notReady.join(','));
    emit({ type: 'error', error: 'not_all_ready', detail: notReady.join(',') });
    startClicked = false;
    startClicks = 0;
    return;
  }
  uiLater(() => clickStartWhenReady(attempt + 1, force), 500);
}

function robotSelectionPending() {
  if (NO_PLAY_SLOT || OPT.robot == null || matchStarted || flow.match
      || !flow.joined || !seated) return false;
  const seat = roomSeats.find(s => s.name === OPT.username);
  return !!seat && seat.robot_id !== OPT.robot;
}

function sendRobotSelection(id) {
  if (!lastSeatPacket || lastSeatPacket.length < 14) return false;
  if (!roomSocket || roomSocket.readyState !== 1) return false;
  const pkt = Buffer.from(lastSeatPacket);
  pkt.writeUInt16LE(id, 3);
  log('send robot selection', id, pkt.toString('hex'), 'ready', roomSocket.readyState);
  const ab = pkt.buffer.slice(pkt.byteOffset, pkt.byteOffset + pkt.byteLength);
  try {
    roomSocket.send(ab);
  } catch (e) {
    log('robot selection send error', String(e));
    return false;
  }
  return true;
}

function maybeSelectRobot() {
  if (!robotSelectionPending() || robotSelecting || uiBusy) return;
  if (robotSelectFails >= 3 || Date.now() - lastRobotSelectAt < 5000) return;
  lastRobotSelectAt = Date.now();
  robotSelecting = true;
  cancelReadyClick();
  if (!sendRobotSelection(OPT.robot)) {
    robotSelecting = false;
    robotSelectFails++;
    lastRobotSelectAt = 0;
    log('robot selection packet unavailable; attempt', robotSelectFails);
    if (robotSelectFails >= 3 && !robotFailReported) {
      robotFailReported = true;
      emit({ type: 'error', error: 'robot_select_failed',
        detail: 'no seat/robot selection packet captured' });
    }
    return;
  }
  uiLater(() => {
    robotSelecting = false;
    const cur = roomSeats.find(s => s.name === OPT.username);
    if (cur && cur.robot_id === OPT.robot) {
      robotSelectFails = 0;
      robotFailReported = false;
      log('robot selected', OPT.robot);
    } else {
      robotSelectFails++;
      log('robot selection not confirmed; current', cur && cur.robot_id,
        'attempts', robotSelectFails);
      if (robotSelectFails >= 3 && !robotFailReported) {
        robotFailReported = true;
        emit({ type: 'error', error: 'robot_select_failed',
          detail: `wanted ${OPT.robot}, room reports ${cur && cur.robot_id}` });
      }
    }
    maybeMoveToSlot();
    uiLater(() => readyIfNeeded(), 800);
  }, 2500);
}

const flow = { booted: false, menu: false, name: false, rooms: false, joined: false, match: false, robotPicker: false };
const uiTimers = new Set();
let uiGeneration = 0;
function uiLater(fn, ms) {
  const id = setTimeout(() => {
    uiTimers.delete(id);
    try { fn(); } catch (e) { log('ui timer error', String(e)); }
  }, ms);
  uiTimers.add(id);
  return id;
}
function cancelUiTimers() {
  for (const id of uiTimers) clearTimeout(id);
  uiTimers.clear();
  uiGeneration++;
  uiBusy = false;
}
let nameAttempts = 0, joinAttempts = 0;
function enterName() {
  if (flow.rooms || flow.joined || joinFatal || spectatorFatal) return;
  if (nameAttempts++ >= 4) return;
  tapBox(0, 640, 270, OPT.username);
  uiLater(() => {
    if (flow.rooms || flow.joined || joinFatal) return;
    globalThis.__ctl.click(640, 326);
    uiLater(enterName, 1500);
  }, 400);
}
function enterRoom() {
  if (flow.joined || joinFatal || spectatorFatal) return;
  if (!flow.rooms) { uiLater(enterRoom, 500); return; }
  if (joinAttempts++ >= 6) { log('join attempts exhausted'); return; }
  if (OPT.code) {
    tapBox(1, 218, 274, OPT.code);
    uiLater(() => {
      if (flow.joined || joinFatal) return;
      globalThis.__ctl.click(410, 274);
      uiLater(enterRoom, 1500);
    }, 300);
  } else if (OPT.create) {
    globalThis.__ctl.click(280, 198);
    uiLater(enterRoom, 1500);
  } else {
    log('no --code or --create; refusing to open a public room');
    emit({ type: 'error', error: 'missing_join_mode' });
    setTimeout(() => process.exit(2), 100);
  }
}
function onTrack(name, params) {
  let p = params;
  if (typeof p === 'string') { try { p = JSON.parse(p); } catch { p = {}; } }
  p = p || {};
  if (OPT.debug && name !== 'settings_snapshot') log('TRACK', name, JSON.stringify(p).slice(0, 300));
  if (name === 'page_view') {
    const path = p.page_path || '';
    if ((path === '/menu' || path === '/multiplayer') && flow.joined) {
      log('left the room screen; exiting');
      emit({ type: 'error', error: 'left_room' });
      setTimeout(() => process.exit(6), 100);
    }
    if (path === '/menu' && !flow.menu) {
      flow.menu = true;
      setTimeout(() => globalThis.__ctl.click(1070, 244), 400);
    } else if (path === '/multiplayer' && !flow.name) {
      flow.name = true;
      enterName();
    } else if (path === '/multiplayer' && flow.name && !flow.rooms) {
      // name prompt completed, room list is visible
    } else if (path === '/robot' || path === '/multi/robot_picker') {
      flow.robotPicker = true;
      log('robot picker open');
    } else if (path === '/room') {
      flow.robotPicker = false;
          // A room screen normally means the previous match ended or was left.
      // If the clock is still advancing, this is a stale page_view: ignore it.
      // If 0x41 stops arriving (aborted match/leave), reset after a short grace.
      const starting = flow.match && !clockStarted && matchStartedAt
        && Date.now() - matchStartedAt < 10000;
      const clockLive = flow.match && clockStarted && lastMatchTime != null
        && lastMatchTime > 0.05 && lastClockChangeAt
        && Date.now() - lastClockChangeAt < 3000;
      const clockEnded = flow.match && clockStarted && lastMatchTime != null
        && lastMatchTime <= 0.05;
      const finalSecond = flow.match && lastMatchTime != null
        && lastMatchTime <= 1.0;
      if (finalSecond) earlyRoomSeen = true;
      const matchLive = starting || clockLive;
      if (resultsPending) {
        // Normal results return: the page view is the authoritative room entry.
        returnToRoom();
      } else if (clockEnded) {
        // A human may click BACK before the next state tick. The final-phase
        // latch lets the end tick emit the final state, then return to the
        // room instead of scheduling result-screen clicks.
        log('room view at the final buzzer; deferring to the end tick');
      } else if (!matchLive && (flow.match || matchWasActive)) {
        returnToRoom();
      } else if (matchLive && !roomResetTimer) {
        const checkRoom = () => {
          roomResetTimer = null;
          if (resultsPending || resultsClickScheduled) return;
          if (!flow.match) {
            // The match ended or stalled before this check fired. The room
            // view is already current; restore readiness and let fresh room
            // packets re-arm the host start.
            if (matchWasActive) returnToRoom();
            return;
          }
          const clockEnded = clockStarted && lastMatchTime != null
            && lastMatchTime <= 0.05;
          if (clockEnded) return;
          const stillStarting = flow.match && !clockStarted && matchStartedAt
            && Date.now() - matchStartedAt < 10000;
          const liveNow = flow.match && clockStarted && lastMatchTime != null
            && lastMatchTime > 0.05 && lastClockChangeAt
            && Date.now() - lastClockChangeAt < 3000;
          if (!stillStarting && !liveNow) {
            log('room screen without a live clock; resetting stale match');
            resetMatchState(false);
            lastRoom06 = null;
            emitRoom();
          } else {
            roomResetTimer = setTimeout(checkRoom, 1000);
          }
        };
        roomResetTimer = setTimeout(checkRoom, 1800);
      }
      // Host START is armed by fresh room packets in applyRoom06; do not arm
      // it from a page view alone, which may still show stale all-ready data.
      if (OPT.debug) log('room screen');
      maybeSelectRobot();
    } else if (path === '/multi/match') {
      onMatchStart();
    }
  }
  if (name === 'name_prompt' && !flow.name) {
    flow.name = true;
    enterName();
  }
  if (name === 'room_list' && !flow.rooms) {
    flow.rooms = true;
    joinAttempts = 0;
    enterRoom();
  }
  if (name === 'room_join') {
    const previousRole = role;
    flow.joined = true;
      host = p.is_host === 'yes' || p.is_host === true || p.is_host === 'true' || p.is_host === 1;
    seated = p.role === 'driver';
    role = p.role;
    const access = String(p.access || '').toUpperCase();
    // PRIVATE and FRIENDS are both non-public, consented lobbies. Refuse
    // PUBLIC, missing, or unknown access values unless explicitly overridden.
    const consentedAccess = access === 'PRIVATE' || access === 'FRIENDS';
    if (!OPT.allowPublic && !consentedAccess) {
      log('room access is', access || '(missing)', '; refusing a non-private lobby');
      emit({ type: 'error', error: 'public_room', detail: access });
      setTimeout(() => process.exit(2), 100);
      return;
    }
    if (!access) log('warning: room access not reported; private lobby expected');
    roomCode = (roomCode || OPT.code).toUpperCase();
    if (OPT.code && roomCode && roomCode !== OPT.code) {
      failJoin('room_code_mismatch', `joined ${roomCode}, expected ${OPT.code}`);
      return;
    }
    log('joined room', roomCode, 'host', host, 'role', p.role);
    emitRoom();
    flushChat();
    if (lastRoom06) applyRoom06(lastRoom06);
    if (!seated) {
      failSpectator(`room_join role=${p.role}`);
      return;
    }
    const readyAndStart = () => {
      // applyRoom06 clicks READY only when our 0x06 ready bit is 0.
      if (host && OPT.start && !startClicked) {
        startClicked = true;
        uiLater(() => clickStartWhenReady(0), 1500);
      }
    };
    if (host && OPT.fuel && !fuelApplied) {
      fuelApplied = true;
      // Room settings > Rules > Fuel count. 720p coordinates. uiBusy starts
      // when this dialog opens; readyIfNeeded retries after fuel setup.
      const raw = String(OPT.fuel).replace('%', '').toLowerCase();
      let clicks = 0, dir = 1;
      if (raw === 'max' || raw === 'full') { log('--fuel max is not supported; use an explicit percentage'); clicks = 0; }
      else {
        const pct = Number(raw);
        if (!Number.isFinite(pct) || pct <= 0) clicks = 0;
        else if (pct < 100) { clicks = Math.round((100 - pct) / 25); dir = -1; }
        else if (pct > 100) { clicks = Math.round((pct - 100) / 25); dir = 1; }
      }
      uiLater(() => { uiBusy = true; globalThis.__ctl.click(752, 118); }, 500);   // room settings
      uiLater(() => globalThis.__ctl.click(794, 118), 1000);  // rules tab
      for (let i = 0; i < clicks; i++) {
        uiLater(() => globalThis.__ctl.click(dir < 0 ? 686 : 931, 632), 1500 + i * 250);
      }
      uiLater(() => globalThis.__ctl.click(454, 688), 1500 + clicks * 250 + 500); // done
      uiLater(() => {
        uiBusy = false;
        maybeMoveToSlot();
        readyIfNeeded();
        readyAndStart();
      }, 1500 + clicks * 250 + 1000);
      log('setting fuel rule', OPT.fuel, 'clicks', clicks, dir < 0 ? 'left' : 'right');
    } else {
      readyAndStart();
    }
  }
  if (name === 'match_start') {
    onMatchStart();
  }
}

globalThis.rbTrack = onTrack;
globalThis.rbUserProperty = () => {};
globalThis.rbLoaded = () => {};

let gameBooted = false;
function bootGame() {
  if (gameBooted) return;
  gameBooted = true;
  emit({ type: 'ready', build: buildHash, binary: OPT.binary });
  setTimeout(() => {
    const rbGame = require(path.join(ASSET_DIR, 'index.js'));
    rbGame(Module)
      .then(() => log('rbGame resolved'))
      .catch((e) => {
        console.error('rbGame rejected', e);
        try { emit({ type: 'error', error: 'game_boot_failed', detail: String(e) }); } catch {}
        setTimeout(() => process.exit(1), 100);
      });
  }, 0);
}

// make the virtual gamepad visible to raylib/GLFW after boot
setTimeout(() => {
  try {
    const e = ev('gamepadconnected', { gamepad: pad });
    globalThis.window.dispatchEvent(e);
    log('gamepadconnected dispatched');
  } catch (e) { log('gamepad event error', String(e)); }
}, 4200);

// Fail loudly if the wasm memory was never captured.
setTimeout(() => {
  if (!mem) {
    log('wasm memory was not captured; aborting');
    try { emit({ type: 'error', error: 'memory_unavailable' }); } catch {}
    setTimeout(() => process.exit(1), 100);
  }
}, 30000);

// title screen: press any button after the runtime has had a moment
setTimeout(() => {
  if (flow.booted) return;
  flow.booted = true;
  log('dismiss title');
  globalThis.__ctl.tapKey(' ', 'Space', 32);
}, 3500);
// retry the title until the menu is visible
let titleRetries = 0;
const titleTimer = setInterval(() => {
  if (flow.menu || titleRetries++ >= 12) { clearInterval(titleTimer); return; }
  log('retry title');
  globalThis.__ctl.tapKey(' ', 'Space', 32);
}, 2000);

// locate the fuel array once the match starts (and retry if the heap moves)
setInterval(maybeScanFuel, 2000);

// state emitter
let seq = 0;
let lastScoreKey = '';
setInterval(() => {
  if (!mem || !matchStarted) return;
  const fuelNow = Date.now();
  const clockStalled = flow.match && (
    (clockStarted && last41At && fuelNow - last41At > 4000)
    || (!clockStarted && matchStartedAt && fuelNow - matchStartedAt > 15000));
  if (clockStalled) {
    log('match clock stalled; stopping state emission');
    emit({ type: 'error', error: 'match_clock_stalled' });
    matchStarted = false;
    flow.match = false;
    if (flow.joined) emitRoom();
    return;
  }
  if (liveFuelAddr && fuelNow - liveFuelLastVerify > 2000) {
    liveFuelLastVerify = fuelNow;
    if (verifyLiveFuel()) {
      liveFuelVerified = true;
      liveFuelVerifyFails = 0;
    } else {
      liveFuelVerifyFails++;
      if (liveFuelVerifyFails >= 2) {
        log('live fuel base moved; relocating');
        liveFuelAddr = 0;
        liveFuelSource = null;
        liveFuelVerified = false;
        liveFuelVerifyFails = 0;
      }
    }
  }
  if (!liveFuelAddr && fuelAddr && fuelNow - lastFuelVerify > 2000) {
    lastFuelVerify = fuelNow;
    if (verifyFuelBase()) {
      fuelVerified = true;
      fuelVerifyFails = 0;
      fuelZeroSince = 0;
    } else {
      fuelVerified = false;
      const anyPresent = [...fuelPacket.values()].some(r => r.count > 0);
      const allZero = fuelBaseAllZero();
      const nearEnd = lastMatchTime != null && lastMatchTime <= 30;
      if (allZero && anyPresent && nearEnd) {
        // The 0x42 sweep lags the last consumption by up to ~3 s. A zeroed
        // base with stale present packets is the normal endgame transition;
        // wait for one full sweep before deciding the base moved.
        if (!fuelZeroSince) fuelZeroSince = fuelNow;
        fuelVerifyFails = 0;
        if (fuelNow - fuelZeroSince >= 6000) {
          log('fuel base moved; relocating after a stale sweep');
          fuelAddr = 0;
          fuelSource = null;
          fuelZeroSince = 0;
          fuelScanCursor = 0x10000;
          lastFuelLocate = 0;
          fuelLocateFails = 0;
          lastFuelScan = 0;
          lastFuelVerify = 0;
        }
      } else {
        fuelZeroSince = 0;
        fuelVerifyFails++;
        if (fuelVerifyFails >= 2) {
          log('fuel base moved; relocating');
          fuelAddr = 0;
          fuelSource = null;
          fuelVerifyFails = 0;
          fuelScanCursor = 0x10000;
          lastFuelLocate = 0;
          fuelLocateFails = 0;
          lastFuelScan = 0;
          lastFuelVerify = 0;
        }
      }
    }
  }
  if (!fuelAddr) maybeScanFuel();
  const robots = readRobots();
  const fuel = readFuel();
  const match = classifyMatch(lastMatchTime, lastCountdown, clockStarted);
  const { phase, substage, countdown } = match;
  // A new match reuses the process and may move the heap. Reset the cached
  // log/record addresses; emitted foul keys are retained so old calls are not
  // replayed into the new match.
  if (phase === 'auto' && lastPinPhase !== 'auto' && lastPinPhase !== 'teleop') {
    foulAddr = 0;
    foulNextScan = 0;
    foulScanFails = 0;
    pinRecordCache.clear();
    pinRecordMiss.clear();
    pinPrev.clear();
  }
  lastPinPhase = phase;
  const pin = updatePin(robots, !match.ended && (phase === 'auto' || phase === 'teleop'));
  const me = robots.find(r => r.is_me) || null;
  const hubTime = match.ended ? 0 : (countdown ? null : lastMatchTime);
  const hub = computeHub(hubTime, autoScores.red, autoScores.blue, activeAlliance(), OPT.hubOrder);
  const s = seq++;
  const fouls = readFouls();
  if (fouls) emitFouls(fouls, s);
  const key = `${scores.red}:${scores.blue}`;
  if (key !== lastScoreKey) {
    lastScoreKey = key;
    emit({ type: 'score', seq: s, red: scores.red, blue: scores.blue,
      auto_red: autoScores.red, auto_blue: autoScores.blue });
  }
  if (OPT.binary) {
    emitFuelBinary(fuel, s);
  }
  const state = {
    type: 'state', seq: s, t: Date.now() / 1000,
    phase, substage,
    time: lastMatchTime,
    time_remaining: lastMatchTime,
    substage_remaining: substageRemaining(lastMatchTime, substage),
    red_score: scores.red, blue_score: scores.blue,
    auto_red_score: autoScores.red, auto_blue_score: autoScores.blue,
    scores: { red: scores.red, blue: scores.blue },
    protocol: protocolVersion,
    ws_open: wsOpen,
    ws_closed: wsClosed,
    frame: activeAlliance() ? (OPT.fieldFrame ? 'field' : 'alliance') : 'unknown',
    alliance: activeAlliance() || 'unknown',
    hub,
    hopper_fuel: me ? me.hopper_fuel : null,
    hopper_capacity: (() => { const our = roomSeats.find(s => s.name === OPT.username); return (our && readRobotCapacity(our.robot_id, our.robot_class)) ?? OPT.hopperCapacity; })(),
    intake_active: me ? me.intake_active : null,
    fuel_ok: fuelPacketCount > 0 && fuel.length === fuelPacketCount
      && (liveFuelAddr ? liveFuelVerified : fuelVerified),
    fuel_source: liveFuelAddr ? liveFuelSource : (fuelAddr ? 'table' : null),
    fouls: fouls ? { red: fouls.red, blue: fouls.blue, count: fouls.count } : null,
    pin,
    me, robots, fuel, fuel_count: fuelPacketCount,
  };
  if (OPT.binary) { state.fuel_bin = true; state.fuel = []; }
  emit(state);
  if (match.ended && flow.match) {
    // Keep emitting the final/end states, but room events and the CLI should
    // no longer consider this a live match.
    if (roomResetTimer) { clearTimeout(roomResetTimer); roomResetTimer = null; }
    flow.match = false;
    matchStarted = false;
    clockStarted = false;
    if (seatDemoteTimer) { clearTimeout(seatDemoteTimer); seatDemoteTimer = null; }
    seatMissingSince = 0;
    log('match ended; room events now report match_active=false');
    if (flow.joined) emitRoom();
    if (earlyRoomSeen) {
      log('room view already seen; returning without results clicks');
      // Restore ready flags from the room packet that arrived before the end
      // tick; a join-only bot otherwise has no fresh 0x06 to ready from.
      returnToRoom();
    } else if (!resultsClickScheduled) {
      resultsClickScheduled = true;
      resultsPending = true;
      resultsAt = Date.now();
      // Results screen: BACK TO THE ROOM is centered at (365, 688).
      uiLater(() => {
        if (resultsPending) { log('results: back to room'); globalThis.__ctl.click(365, 688); }
      }, 3500);
      uiLater(() => {
        if (resultsPending) { log('results: retry back to room'); globalThis.__ctl.click(365, 688); }
      }, 7500);
      uiLater(() => {
        if (resultsPending) { log('results: final back to room'); globalThis.__ctl.click(365, 688); }
      }, 15000);
      uiLater(() => {
        if (resultsPending) {
          log('results screen did not return to the room; exiting');
          emit({ type: 'error', error: 'results_stuck' });
          setTimeout(() => process.exit(6), 100);
        }
      }, 20000);
    }
  }
}, Math.max(1, Math.floor(1000 / OPT.emitHz)));

let trace = null;
function finishTrace() {
  if (!trace) return;
  clearInterval(trace.timer);
  const meta = {
    regions: trace.regions, per: trace.per, hz: trace.hz,
    frames: trace.data.length, times: trace.times,
    me: readRobots().find(r => r.is_me) || null,
  };
  try {
    fs.writeFileSync(trace.path + '.bin', Buffer.concat(trace.data));
    fs.writeFileSync(trace.path + '.json', JSON.stringify(meta));
    log('trace written', trace.path, meta.frames, meta.per);
  } catch (e) { log('trace write error', String(e)); }
  trace = null;
}
function startTrace(cmd) {
  if (trace) return;
  const regions = (cmd.regions || []).map(([start, len]) => ({ start: Number(start), len: Number(len) }));
  if (!regions.length || !mem) return;
  const per = regions.reduce((a, r) => a + r.len, 0);
  trace = {
    regions, per,
    hz: Math.max(1, Math.min(120, Number(cmd.hz) || 60)),
    frames: Math.max(1, Math.min(1200, Number(cmd.frames) || 180)),
    path: cmd.path || '/tmp/opencode/trace',
    data: [], times: [], timer: null,
  };
  trace.timer = setInterval(() => {
    if (!trace || !mem) return;
    const parts = trace.regions.map(r => {
      const end = Math.min(r.start + r.len, mem.buffer.byteLength);
      if (r.start >= end) return Buffer.alloc(0);
      return Buffer.from(mem.buffer, r.start, end - r.start).slice();
    });
    trace.data.push(Buffer.concat(parts));
    trace.times.push(Date.now());
    if (trace.data.length >= trace.frames) finishTrace();
  }, Math.max(1, Math.round(1000 / trace.hz)));
  log('trace started', JSON.stringify(trace.regions), 'hz', trace.hz, 'frames', trace.frames, 'path', trace.path);
}

// stdin command API
const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin, terminal: false });
if (process.argv.includes('--exit-on-stdin-close')) {
  rl.on('close', () => { log('stdin closed; exiting'); process.exit(0); });
}
rl.on('line', (line) => {
  const s = line.trim();
  if (!s) return;
  let cmd;
  try { cmd = JSON.parse(s); } catch { log('bad command', s); return; }
  if (cmd.type === 'input') applyInput(cmd);
  else if (cmd.type === 'chat') queueChat(cmd.text);
  else if (cmd.type === 'click') globalThis.__ctl.click(Number(cmd.x) || 0, Number(cmd.y) || 0);
  else if (cmd.type === 'drag') {
    const x1 = Number(cmd.x1) || 0, y1 = Number(cmd.y1) || 0;
    const x2 = Number(cmd.x2) || 0, y2 = Number(cmd.y2) || 0;
    mouse('mousemove', x1, y1, 0, 0);
    setTimeout(() => mouse('mousedown', x1, y1, 0, 1), 100);
    for (let i = 1; i <= 12; i++) {
      setTimeout(() => mouse('mousemove',
        Math.round(x1 + (x2 - x1) * i / 12),
        Math.round(y1 + (y2 - y1) * i / 12), 0, 1), 200 + i * 40);
    }
    setTimeout(() => mouse('mouseup', x2, y2, 0, 0), 800);
  }
  else if (cmd.type === 'pad') {
    if (Array.isArray(cmd.axes)) for (let i = 0; i < Math.min(pad.axes.length, cmd.axes.length); i++) pad.axes[i] = Number(cmd.axes[i]) || 0;
    if (Array.isArray(cmd.buttons)) for (let i = 0; i < Math.min(pad.buttons.length, cmd.buttons.length); i++) {
      const v = cmd.buttons[i];
      const on = typeof v === 'object' ? !!v.pressed : !!v;
      pad.buttons[i].pressed = on;
      pad.buttons[i].value = on ? (typeof v === 'object' ? Number(v.value ?? 1) : 1) : 0;
    }
    pad.timestamp = performance.now();
    refreshPad();
    log('PAD', JSON.stringify({ axes: pad.axes, buttons: pad.buttons.map(b => b.pressed ? 1 : 0) }));
  }
  else if (cmd.type === 'trace') startTrace(cmd);
  else if (cmd.type === 'dump06') { if (lastRoom06) fs.writeFileSync(cmd.path || '/tmp/opencode/room06.bin', lastRoom06); }
  else if (cmd.type === 'sendroom') {
    const b = Buffer.from(String(cmd.hex || ''), 'hex');
    if (roomSocket && roomSocket.readyState === 1) {
      roomSocket.send(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
      log('sendroom', cmd.hex);
    } else {
      log('sendroom: no room socket');
    }
  }
  else if (cmd.type === 'fuelpacket') {
    const missing = [];
    for (let i = 0; i < fuelPacketCount; i++) if (!fuelPacket.has(i)) missing.push(i);
    log('fuelpacket size', fuelPacket.size, 'count', fuelPacketCount,
      'missing', missing.length, missing.slice(0, 20).join(','));
    if (cmd.path) fs.writeFileSync(cmd.path, JSON.stringify({
      size: fuelPacket.size, count: fuelPacketCount, missing,
      present: [...fuelPacket.values()].filter(r => r.count > 0).length,
    }, null, 1));
  }
  else if (cmd.type === 'fuelcandidates') {
    const c = fuelCandidateBases();
    log('fuel candidates', JSON.stringify(c));
    if (cmd.path) fs.writeFileSync(cmd.path, JSON.stringify(c, null, 1));
  }
  else if (cmd.type === 'memfind') {
    if (!mem) { log('memfind: no memory'); }
    else {
      const pat = Buffer.from(String(cmd.hex || ''), 'hex');
      const limit = Math.min(2000, Number(cmd.limit) || 50);
      const a = u8();
      const buf = Buffer.from(a.buffer, a.byteOffset, a.byteLength);
      const out = [];
      if (pat.length) {
        let pos = 0;
        while (out.length < limit) {
          const j = buf.indexOf(pat, pos);
          if (j < 0) break;
          out.push(j);
          pos = j + 1;
        }
      }
      if (cmd.path) fs.writeFileSync(cmd.path, JSON.stringify(out));
      log('memfind', cmd.hex, 'hits', out.length, out.slice(0, 12).map(x => '0x' + x.toString(16)).join(','));
    }
  }
  else if (cmd.type === 'dumpat') {
    const addr = Number(cmd.addr);
    const len = Math.min(65536, Number(cmd.len) || 256);
    if (mem && Number.isFinite(addr) && addr >= 0) {
      const a = u8();
      const end = Math.min(a.length, addr + len);
      fs.writeFileSync(cmd.path || '/tmp/opencode/dumpat.bin', Buffer.from(a.buffer, a.byteOffset + addr, end - addr));
      log('dumpat', '0x' + addr.toString(16), end - addr);
    } else {
      log('dumpat: bad address');
    }
  }
  else if (cmd.type === 'traceme') {
    const p = findPose(OPT.username);
    if (p && mem) {
      const start = Math.max(0, p.addr - 0x20);
      startTrace({ regions: [[start, 0x100]], hz: cmd.hz || 20,
        frames: cmd.frames || 60, path: cmd.path || '/tmp/opencode/traceme' });
    } else {
      log('traceme: no pose for', OPT.username);
    }
  }
  else if (cmd.type === 'dumpstruct') {
    const name = cmd.name || OPT.username;
    const p = findPose(name);
    if (p && mem) {
      const a = u8();
      const start = Math.max(0, p.addr - 0x20);
      const end = Math.min(a.length, p.addr + 0x80);
      fs.writeFileSync(cmd.path || '/tmp/opencode/struct.bin', Buffer.from(a.buffer, a.byteOffset + start, end - start));
      log('struct dumped', name, 'addr=0x' + p.addr.toString(16), 'start=0x' + start.toString(16));
    } else {
      log('struct dump: no pose for', name);
    }
  }
  else if (cmd.type === 'dumpws') { fs.writeFileSync(cmd.path || '/tmp/opencode/wsdump.json', JSON.stringify(wslog)); }
  else if (cmd.type === 'dumpmem') { if (mem) fs.writeFileSync(cmd.path || '/tmp/opencode/memdump.bin', Buffer.from(mem.buffer)); }
  else if (cmd.type === 'ready') {
    const ourSeat = roomSeats.find(s => s.name === OPT.username);
    if (ourSeat && ourSeat.ready === false && !matchStarted && !uiBusy && !resultsPending) {
      readyIfNeeded();
    }
  }
  else if (cmd.type === 'start') clickStartWhenReady(0, true);
  else if (cmd.type === 'leave') globalThis.__ctl.click(144, 688);
  else if (cmd.type === 'quit') process.exit(0);
  else if (cmd.type === 'ping') emit({ type: 'pong', t: Date.now() / 1000 });
});

process.on('SIGINT', () => process.exit(0));
process.on('SIGTERM', () => process.exit(0));
log('ENGINE READY');
