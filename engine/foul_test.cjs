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
const ctx = {
  mem: { buffer: buf },
  u8: () => new Uint8Array(buf.buffer),
  u16: (o) => buf.readUInt16LE(o),
  f32: (o) => buf.readFloatLE(o),
  buildHash: 'b654373',
  roomSeats: [{ name: 'TestBot', robot_id: 359 }, { name: 'Enemy', robot_id: 4414 }],
  Buffer, Math, Date, Number, JSON, Object, console,
  log: () => {}, emit: () => {},
};
vm.createContext(ctx);
vm.runInContext(code + '\nthis.__read = readFoulsAt; this.__decode = foulDecode;'
  + 'this.__pin = updatePin; this.__cd = pinCountdown;', ctx);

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
buf.writeFloatLE(1.0, 0x27094C);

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

buf.writeFloatLE(0.0, 0x27094C);
pin = ctx.__pin(robots, true);
assert.strictEqual(pin.state, 'pending', 'pending state when ring drained');
assert.strictEqual(pin.active, false, 'not active when ring drained');

buf.writeFloatLE(0.0, REC + 0x74);
pin = ctx.__pin(robots, true);
assert.strictEqual(pin.state, 'inactive', 'inactive state when no residual');

buf.writeFloatLE(1.9, REC + 0x74);
buf.writeFloatLE(9.0, 0x27094C);
assert.strictEqual(ctx.__cd(), null, 'out-of-range countdown rejected');
pin = ctx.__pin(robots, true);
assert.strictEqual(pin.state, 'unknown', 'unknown when countdown unavailable');
assert.strictEqual(pin.active, false, 'not active when countdown unavailable');

ctx.buildHash = 'other-build';
assert.strictEqual(ctx.__cd(), null, 'countdown gated on build');

console.log('foul/pin tests OK');
