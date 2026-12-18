// Offline tests for the foul-log and pin-timer parsers in headless.cjs.
// The parsers are module-private, so this extracts the two blocks and runs
// them against synthetic memory buffers in a vm sandbox.
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert');
const path = require('node:path');

const src = fs.readFileSync(path.join(__dirname, 'headless.cjs'), 'utf8');
function block(startText, endText) {
  const a = src.indexOf(startText);
  const b = src.indexOf(endText, a);
  assert(a >= 0 && b > a, `could not slice ${startText}`);
  return src.slice(a, b);
}
const code = block('const FOUL_RULES', '\n// ---------------------------------------------------------------------------\n// pin timer')
  + '\n'
  + block('const PIN_PERIOD', '\n// ---------------------------------------------------------------------------\n// UI flow');

const buf = Buffer.alloc(0x400000);
const emitted = [];
const ctx = {
  emitted,
  mem: { buffer: buf },
  u8: () => new Uint8Array(buf.buffer),
  u16: (o) => buf.readUInt16LE(o),
  f32: (o) => buf.readFloatLE(o),
  buildHash: '2fc795a',
  BUILD_MEM_SHIFT: { 'b654373': 0x0, '06f1ccc': 0x9d0, '2fc795a': 0xc00 },
  MEM_SHIFT: 0xc00,
  roomSeats: [
    { name: 'TestBot', robot_id: 359 }, { name: 'Enemy', robot_id: 4414 },
    { name: 'Far1', robot_id: 111 }, { name: 'Far2', robot_id: 222 },
  ],
  Buffer, Math, Date, Number, JSON, Object, console,
  log: () => {}, emit: (e) => emitted.push(e),
};
vm.createContext(ctx);
vm.runInContext(code + '\nthis.__read = readFoulsAt; this.__decode = foulDecode;'
  + 'this.__pin = updatePin; this.__cd = pinCountdown; this.__prec = pinRecord;'
  + 'this.__emitFouls = emitFouls;'
  + 'this.__resetEmit = () => { foulEmitted = new Set(); };'
  + 'this.__clearPin = () => { pinRecordCache.clear(); pinRecordMiss.clear(); pinPrev.clear(); };', ctx);

const FOUL_BASE = 0x10000;
function writeFouls(count, counters) {
  buf.fill(0, FOUL_BASE - 0x60, FOUL_BASE + 0x100);
  for (let i = 0; i < count; i++) {
    const o = FOUL_BASE + i * 8;
    buf.writeFloatLE(100 - i * 0.5, o);
    const severity = i % 2;
    const robot = i % 6;
    const rule = (i % 3) + 1;
    buf.writeUInt32LE(0x01000000 | (rule << 16) | (robot << 8) | severity, o + 4);
  }
  buf.writeUInt32LE(count, FOUL_BASE + 0x80);
  buf.writeUInt32LE(counters.blueMinor, FOUL_BASE - 0x5C);
  buf.writeUInt32LE(counters.redMinor, FOUL_BASE - 0x58);
  buf.writeUInt32LE(counters.blueMajor, FOUL_BASE - 0x54);
  buf.writeUInt32LE(counters.redMajor, FOUL_BASE - 0x50);
}

// 11 calls, counters agree.
writeFouls(11, { blueMinor: 0, redMinor: 3, blueMajor: 0, redMajor: 8 });
let r = ctx.__read(FOUL_BASE);
assert(r && r.count === 11, 'valid 11-call log parses');
assert(r.events.length === 11, 'all events decoded');
assert(r.red.minor === 3 && r.red.major === 8, 'team counters read');

// 16 calls, counters sum 17: cumulative counters are allowed to exceed the log.
writeFouls(16, { blueMinor: 0, redMinor: 9, blueMajor: 0, redMajor: 8 });
r = ctx.__read(FOUL_BASE);
assert(r && r.count === 16, '16-call log with cumulative counters parses');

// Invalid severity / robot are rejected.
writeFouls(2, { blueMinor: 0, redMinor: 1, blueMajor: 0, redMajor: 1 });
buf.writeUInt32LE(0x01000000 | (1 << 16) | (6 << 8) | 1, FOUL_BASE + 4);
assert(ctx.__read(FOUL_BASE) === null, 'robot > 5 rejected');
writeFouls(2, { blueMinor: 0, redMinor: 1, blueMajor: 0, redMajor: 1 });
buf.writeUInt32LE(0x01000000 | (1 << 16) | (0 << 8) | 2, FOUL_BASE + 4);
assert(ctx.__read(FOUL_BASE) === null, 'severity > 1 rejected');

// Decoder (cross-realm objects, compare fields).
let d = ctx.__decode(0x01020000);
assert.strictEqual(d.rule, 'G418');
assert.strictEqual(d.severity, 'minor');
assert.strictEqual(d.robot_index, 0);
d = ctx.__decode(0x01030001);
assert.strictEqual(d.rule, 'G420');
assert.strictEqual(d.severity, 'major');

// Synthetic robot record + countdown.
const REC = 0x20000;
buf.write('TestBot', REC, 'utf8');
buf.writeUInt16LE(359, REC + 0x18);
buf.writeFloatLE(10.0, REC + 0x38);
buf.writeFloatLE(4.0, REC + 0x60);
buf.writeFloatLE(2.5, REC + 0x68);
buf.writeFloatLE(1.9, REC + 0x74);
buf.writeFloatLE(9.0, 0x27094C); // decoy at the old build's address
buf.writeFloatLE(1.0, 0x27154C);

const robots = [
  { name: 'TestBot', alliance: 'red', x: 0, y: 0 },
  { name: 'Enemy', alliance: 'blue', x: 1, y: 0 },
];

let pin = ctx.__pin(robots, true);
assert(pin, 'pin parsed');
assert.strictEqual(pin.state, 'active', 'active state');
assert.strictEqual(pin.active, true, 'active flag');
assert.strictEqual(pin.seconds, 2.5, 'cumulative timer');
assert.strictEqual(pin.pending_seconds, 1.9, 'pending timer');
assert.strictEqual(pin.robot, 'Enemy', 'victim selected');
assert.strictEqual(pin.countdown, 1.0, 'countdown');

buf.writeFloatLE(0.0, 0x27154C);
pin = ctx.__pin(robots, true);
assert.strictEqual(pin.state, 'pending', 'pending state when ring drained');
assert.strictEqual(pin.active, false, 'not active when ring drained');

buf.writeFloatLE(0.0, REC + 0x74);
pin = ctx.__pin(robots, true);
assert.strictEqual(pin.state, 'inactive', 'inactive state when no residual');

buf.writeFloatLE(1.9, REC + 0x74);
buf.writeFloatLE(9.0, 0x27154C);
assert.strictEqual(ctx.__cd(), null, 'out-of-range countdown rejected');
pin = ctx.__pin(robots, true);
assert.strictEqual(pin.state, 'unknown', 'unknown when countdown unavailable');
assert.strictEqual(pin.active, false, 'not active when countdown unavailable');

// S2: victim-only t74 must not make the pinner look pending.
const ENEMY = 0x21000;
buf.write('Enemy', ENEMY, 'utf8');
buf.writeUInt16LE(4414, ENEMY + 0x18);
buf.writeFloatLE(0, ENEMY + 0x38);
buf.writeFloatLE(0, ENEMY + 0x60);
buf.writeFloatLE(0, ENEMY + 0x68);
buf.writeFloatLE(1.9, ENEMY + 0x74);
buf.writeFloatLE(0.0, REC + 0x68);
buf.writeFloatLE(0.0, REC + 0x74);
buf.writeFloatLE(0.0, 0x27154C);
ctx.__clearPin();
// With both t68 values 0, the record that holds t74 is the pinner in either
// robot order.
pin = ctx.__pin(robots, true);
assert.strictEqual(pin.state, 'pending', 'held t74 sets pending');
assert.strictEqual(pin.pending_seconds, 1.9, 'pending uses held t74');
pin = ctx.__pin([robots[1], robots[0]], true);
assert.strictEqual(pin.state, 'pending', 'order-independent pending');
assert.strictEqual(pin.pending_seconds, 1.9, 'order-independent pending value');

// S1: a closer pair with no timer must not hide a farther pinning pair.
buf.writeFloatLE(0.0, REC + 0x68);
buf.writeFloatLE(0.0, ENEMY + 0x74);
function writeRecord(addr, name, id, t68, t74) {
  buf.write(name, addr, 'utf8');
  buf.writeUInt16LE(id, addr + 0x18);
  buf.writeFloatLE(5, addr + 0x38);
  buf.writeFloatLE(1, addr + 0x60);
  buf.writeFloatLE(t68, addr + 0x68);
  buf.writeFloatLE(t74, addr + 0x74);
}
writeRecord(0x22000, 'Far1', 111, 2.0, 1.0);
writeRecord(0x23000, 'Far2', 222, 2.0, 1.0);
buf.writeFloatLE(1.0, 0x27154C);
ctx.__clearPin();
const robots2 = [
  { name: 'TestBot', alliance: 'red', x: 0, y: 0 },
  { name: 'Enemy', alliance: 'blue', x: 0.1, y: 0 },
  { name: 'Far1', alliance: 'red', x: 5, y: 0 },
  { name: 'Far2', alliance: 'blue', x: 5.1, y: 0 },
];
pin = ctx.__pin(robots2, true);
assert(pin, 'farther timer pair found');
assert.strictEqual(pin.seconds, 2.0, 'farther pair timer');
assert.strictEqual(pin.robot, 'Far2', 'farther pair victim');
assert.strictEqual(pin.timers.Far1, 2.0, 'farther pair timers');

// S1b: a closer stale timed pair must not outrank a farther pin whose t74
// is currently rising.
buf.writeFloatLE(10.0, REC + 0x68);
buf.writeFloatLE(4.29, REC + 0x74);
buf.writeFloatLE(2.5, 0x22000 + 0x68);
buf.writeFloatLE(0.5, 0x22000 + 0x74);
buf.writeFloatLE(2.5, 0x23000 + 0x68);
buf.writeFloatLE(0.5, 0x23000 + 0x74);
ctx.__pin(robots2, true); // seed pinPrev; the closer stale pair is selected
buf.writeFloatLE(0.6, 0x22000 + 0x74);
buf.writeFloatLE(0.6, 0x23000 + 0x74);
pin = ctx.__pin(robots2, true);
assert.strictEqual(pin.timers.Far1, 2.5, 'rising pair outranks stale closer pair');
assert.strictEqual(pin.robot, 'Far2', 'rising pair victim');

// Rotated 16-slot log is sorted chronologically.
writeFouls(3, { blueMinor: 0, redMinor: 2, blueMajor: 0, redMajor: 1 });
buf.writeFloatLE(90, FOUL_BASE);
buf.writeFloatLE(100, FOUL_BASE + 8);
buf.writeFloatLE(95, FOUL_BASE + 16);
r = ctx.__read(FOUL_BASE);
assert(r && r.events[0].clock === 100 && r.events[1].clock === 95
  && r.events[2].clock === 90, 'rotated log sorted');

// Count above the 16 slots is rejected.
writeFouls(17, { blueMinor: 0, redMinor: 9, blueMajor: 0, redMajor: 8 });
assert(ctx.__read(FOUL_BASE) === null, 'count > 16 rejected');

// Zero id and oversized names are rejected.
const ZERO = 0x24000;
writeRecord(ZERO, 'ZeroBot', 0, 1, 1);
assert(ctx.__prec('ZeroBot', 0) === null, 'id 0 rejected');
assert(ctx.__prec('A'.repeat(24), 0) === null, 'name > 23 bytes rejected');

// Foul event dedup: a full log and multiple new calls between ticks.
const ev = (clock, robot = 0) => ({ clock, rule: 'G418', severity: 'minor', robot_index: robot });
ctx.__resetEmit();
emitted.length = 0;
ctx.__emitFouls({ count: 2, events: [ev(10), ev(9)] }, 1);
assert.strictEqual(emitted.length, 2, 'initial calls emitted');
ctx.__emitFouls({ count: 3, events: [ev(10), ev(9), ev(8)] }, 2);
assert.strictEqual(emitted.length, 3, 'only the new call emitted');
ctx.__resetEmit();
emitted.length = 0;
ctx.__emitFouls({ count: 1, events: [ev(7)] }, 3);
assert.strictEqual(emitted.length, 1, 'first call after a fresh reset emits');
// A full 16-slot log with two new calls between ticks emits both.
const full = Array.from({ length: 16 }, (_, i) => ev(100 - i, 0));
ctx.__resetEmit();
emitted.length = 0;
ctx.__emitFouls({ count: 16, events: full }, 5);
assert.strictEqual(emitted.length, 16, 'full log initial emit');
ctx.__emitFouls({ count: 16, events: [ev(81), ev(80), ...full.slice(0, 14)] }, 6);
assert.strictEqual(emitted.length, 18, 'two new calls at full capacity emitted');

ctx.buildHash = 'other-build';
assert.strictEqual(ctx.__cd(), null, 'countdown gated on build');
ctx.buildHash = null;
assert.strictEqual(ctx.__cd(), null, 'countdown gated when build is unknown');

console.log('foul/pin tests OK');
