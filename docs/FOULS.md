# Fouls and pinning (live capture notes)

Captured on build `b654373`, protocol `1`, and rechecked on the pinned build
`2fc795a`. Unless noted, values below are from a live 2-robot match in room
`CZ5A5` (red `potat9086` / 4414, blue `DummyBot` / 359, one spectator) with
5 Hz memory snapshots plus the full websocket stream.

Build `2fc795a` adds static notice text to the wasm data segment, shifting
absolute BSS/heap addresses by `+0xc00` relative to `b654373` (static data
shifts `+0xb70`). The foul-log signature, robot-record offsets, and heap
scanning are unchanged; only fixed addresses such as the pin countdown move.

Fouls are **not carried in a dedicated socket packet**. The client's wasm
simulation owns the automatic referee and keeps a per-match foul event log and
team counters in the heap. The websocket `0x41` frame only mirrors a few of the
counters (see below).

## Event log

A fixed-capacity array of 8-byte entries:

```
f32 time        // match clock at the call
u32 code
```

`code` is a packed little-endian value:

```
byte 0  severity   0 = minor, 1 = major
byte 1  robot      0..5, index into the robot/seat order
byte 2  rule       1 = G403, 2 = G418, 3 = G420
byte 3  always 1
```

i.e. `code = 0x01000000 | (rule << 16) | (robot << 8) | severity`.

The entry count is stored 0x80 bytes after the start of the array. The array in
the captured match was at `0x1F5BB0`, count at `0x1F5C30`; this is heap memory,
so scan for it rather than hard-coding the address.

Signature for a scan: `count` consecutive 8-byte slots (up to 16) where `time`
is a finite float in `[-5, 170]`, the low byte is severity `0/1`, byte 1 is
robot `0..5`, byte 2 is rule `1..3`, and byte 3 is `0x01`. The count at
`array + 0x80` is the log length. The four counters are cumulative and may
exceed the 16-slot log; require their sum to be at least the log length, not
equal to it. Entries are sorted by clock after reading so a rotated full log
still parses in chronological order.

## Team counters

Four `u32` counters live at fixed offsets relative to the event array:

```
array - 0x5C   blue minor
array - 0x58   red minor
array - 0x54   blue major
array - 0x50   red major
```

These are the values the referee panel renders as `RED x MINOR y MAJOR` /
`BLUE x MINOR y MAJOR`. They are not a separate socket field; the in-memory
counters are the authoritative copy. (The `0x41` fields at decimal offsets
20/22/24/26 are a different four-value block and do not match these counters.)

## Captured match

11 calls, all on red robot 0 (4414). Team totals: red 3 minor / 8 major,
blue 0 / 0.

| clock | rule | severity | robot | team |
| --- | --- | --- | --- | --- |
| 157.568 | G403 | major | 0 | 4414 |
| 154.544 | G403 | major | 0 | 4414 |
| 147.520 | G403 | major | 0 | 4414 |
| 94.050 | G418 | minor | 0 | 4414 |
| 91.059 | G418 | major | 0 | 4414 |
| 81.128 | G418 | minor | 0 | 4414 |
| 29.701 | G420 | major | 0 | 4414 |
| 26.442 | G420 | major | 0 | 4414 |
| 23.642 | G418 | minor | 0 | 4414 |
| 23.442 | G420 | major | 0 | 4414 |
| 4.559 | G420 | major | 0 | 4414 |

The G418 pair `94.050 -> 91.059` is **2.991 s** apart: the minor is called at
3 s of pin, the major 3 s later if the pin is not broken. This confirms the
3-second escalation from the 2026 manual.

## Engine representation

`engine/headless.cjs` scans for the event array on start/reset and on a
rate-limited backoff, validates the `count` slots plus the four counters, and
then reads it every state tick. New calls are deduplicated by
`clock:rule:severity:robot`, so a full 16-slot log and multiple calls between
ticks are handled. Keys are retained across matches, so a new match does not
re-emit old entries; a mid-match join still replays the calls already in the
log once.

State (`state.fouls`; `null` while the log is unreadable):

```json
"fouls": {
  "red":  { "minor": 3, "major": 8 },
  "blue": { "minor": 0, "major": 0 },
  "count": 11
}
```

A new call produces a `foul` event:

```json
{"type":"foul","seq":123,"t":1796839599.5,"clock":91.059,
 "rule":"G418","severity":"major","robot_index":0,
 "name":"potat9086","team_id":4414,"alliance":"red"}
```

`robot_index` is looked up in the current `0x06` seat list; with the normal
one-robot-per-seat layout `seat == robot_index`. If the two ever diverge, use
the name/team number rather than assuming the index.

The CLI prints each event as:

```text
foul G418 major red 4414 potat9086 robot=0 clock=91.059
```

and adds `fouls=r3/8 b0/0` to the periodic state line.

The log holds at most 16 calls. Once full, the newest call overwrites the
oldest slot. The engine emits any entry it has not seen before (keyed by
`clock:rule:severity:robot`), so overwriting and multiple calls between state
ticks are covered.

## Pin timer (the ring)

The ring is **not** a center-to-center distance and it is not pinner-only.
Each robot has a record in the heap with a running pin timer, and every client
has the record, so the ring is visible to the pinner, the victim, and
spectators.

Record layout (name string is the anchor):

```
+0x00  24-byte zero-padded name
+0x18  u16 robot/team id
+0x38  f32 (pin-related / cumulative)
+0x60  f32
+0x68  f32  current pin timer
+0x74  f32  current pin timer (pair)
```

Captured values from the pinner's record during a sustained pin:

```text
clock   +0x68
159.53  0.017
157.00  2.583   <- first G418 call
154.00  5.583
151.00  8.583
148.00 11.550
145.00 14.550
```

The timer increases continuously while the pin is active. The victim's record
stays near zero, so the ring is driven by the pinner's timer. In a victim-side
client the same pinner record is present (verified at `0x23E204` in one run),
which is why the ring is visible on every client. Addresses are heap memory;
scan for the name and validate `+0x18` against the seat's robot id.

### Countdown / release behavior

There is also a separate **3 s countdown** that drives the visible ring. It is
at `0x27094C` in build `b654373` and `0x27154C` in build `2fc795a` (`+0xc00`).
It was verified with a push / full release / re-approach capture:

```text
active pin:   3.000 -> 2.967 -> ... -> 0.067, then resets to 3.000 every 3 s
short backoff: the pin state stays active; the countdown continues on its 3 s
               cycle rather than dropping to zero
full release:  1.800 -> 1.100 -> 0.100 -> 0.000 over ~1.8 s, then stays 0
```

The drain rate is **1.0 per second**, clamped at 0. The 3 s reset only happens
while the pin is still active; once the pair is fully released the countdown
drains to 0 and stops. The ring is drawn from this value (fill =
`3 - countdown`).

The engine exposes `state.pin` with `seconds` (the cumulative pinner timer),
`pending_seconds` (the held `+0x74`), `countdown` (the 3 s value), `fill`,
`next_interval_in`, `intervals`, the victim, and the pair's `timers`/`raw`
maps. `countdown` and `seconds` are the game values; `next_interval_in`/
`intervals` are timer estimates, not a promise of a foul.

The countdown address is build-specific:

| Build | 3 s countdown |
| --- | --- |
| `b654373` | `0x27094C` |
| `06f1ccc` | `0x27131C` (`+0x9d0`) |
| `2fc795a` | `0x27154C` (`+0xc00`) |

The engine uses this build-to-shift table and checks the memory bound before
reading the float; on an unknown build it reports `countdown`/`fill` as `null`,
`active` as false, and `state` as `"unknown"`. When no pair has a nonzero
timer, `state.pin` is `null` rather than an `"inactive"` object.

## Foul assessment is contact-gated

The cumulative timer and the `pinning` stat flag are **not** the foul trigger.
In a push/full-release capture:

```text
retreat at 156.50 (pinner backs from ~1.0 m to ~4.6 m)
G418 log: 156.976 only; no G418 during retreat or idle
cumulative +0x68: 5.74 -> 10.67 while retreating/idle
pinning flag: 1 at 158.40 and stayed 1
countdown 0x27094C (b654373): last reset at 155.90, drained to 0, stopped
```

So a bot can keep the cumulative timer and `pinning` flag up while sitting in
range, and receive **no further G418 calls**. The auto-referee assesses a foul
only while the robots are in active contact/pin. Treat `state.pin` as the ring
timer and use `foul` events for actual calls. `next_interval_in` is only a
timer boundary; it does not guarantee a foul.

`pin.active` tracks the ring: it becomes false once the countdown has drained
to 0 and stopped. `pin.state` is `"active"` while the ring is live,
`"pending"` when the ring has drained but `pending_seconds` is still held,
`"inactive"` when both are zero, and `"unknown"` when the countdown address is
unavailable. When no pair has a nonzero timer, `state.pin` is `null`.
`pin.seconds`/`raw` may still show a rising cumulative value after release,
but that is not a live pin and does not produce more calls.

## Pin states

The fields support these states (plus `"unknown"` when the countdown is
unavailable):

- **active** — the ring/pin episode is live. The auto-referee can assess a
  foul only while the robots are also in active contact. The `pinning` stat
  flag and the cumulative `+0x68` timer are *not* sufficient to identify
  contact; both stayed set through a full release. Use the `foul` events for
  actual assessments.
- **pending** — contact has ended but the residual pin timer is retained. The
  record's `+0x74` timer **held at 4.29** while the bot backed from ~1.0 m to
  ~4.6 m; it did not drain. Re-pinning resumes from that value, so the next
  3 s interval arrives **sooner** than a pin started from zero. This is the
  state the circle shows while it is partially filled.
- **inactive** — `pending_seconds` is 0 and the ring countdown has drained to
  0. The next pin starts from zero.

`state.pin.pending_seconds` exposes the held `+0x74` value. The ring countdown
(`countdown`/`fill`) drains at 1.0/s on release, but the held timer is what
determines the re-pin head start. A dedicated short-release/re-pin capture was
attempted to measure the exact head start; the runner died before writing the
trace, so that timing remains to be confirmed.

## Still open

- The countdown address is gated by a per-build shift table and range-checked,
  but range checking cannot detect a move to a different float in `0..3` on an
  unknown build. A dynamic locator (correlating with the record timers or the
  foul log) is the robust next step.
- Pair selection prefers a pair whose `+0x74` is currently rising. If no pair
  is rising, it falls back to the closest timed pair, so a stale closer pair
  can still win in that fallback.
- When the seat's robot id is unknown (for example a spectator before the
  `0x06` roster arrives), records are matched by name plus the layout
  signature; names are assumed unique.
- Foul keys are `clock:rule:severity:robot`. A new match that repeats the
  exact same key as an old emitted call would be suppressed. This is unlikely
  but possible because the match clock resets each match.
- Rule attribution above comes from the event `rule` byte. Team attribution
  comes from the panel counters and the robot index; with more than one robot
  per alliance the index -> seat mapping needs one confirming capture.
- G420 did award majors in the last 30 s; no Level 3 tower points were
  observed. Do not assume a point value.
