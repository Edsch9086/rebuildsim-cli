# REBUILD Simulator — observed protocol and memory map

Build `2fc795a` (protocol and memory observations below were captured on
`b654373` and rechecked against `2fc795a`). All multi-byte values little-endian.
This is a working map, not an official spec; the server/client may change
without notice.

## 1. WebSocket

- URL: `wss://rebuildsim.com/ws`
- Binary frames, no subprotocol.
- The server accepts the socket but sends nothing until the client hello.

### 1.1 Hello (C→S, 67 bytes)

```
01 6c 00 00 00  44 55 42 52  62 36 35 34 33 37 33  00 ... 00
^  ^^^^^^^^^^^  ^^^^^^^^^^^  ^^^^^^^^^^^^^^^^^^^
|  u32 108?     "DUBR"       build hash "b654373"
type
```

The rest is zero padding; the b654373 hello ends in zero bytes, not a trailing
`04`. Build `2fc795a` keeps the same packet shape and replaces the build-hash
bytes with its own hash. The real engine sends this for you; a native client
should copy the current build hash from the page.

### 1.2 Handshake responses

```
S→C  02 2f e1 c9 5a 00        // 6 bytes: client/connection id
S→C  3e 00                    // 2 bytes: heartbeat
S→C  21 00 01 00 00           // 5 bytes: protocol version 1
C→S  31 00 00                 // ack
S→C  32 ...                   // room list chunks (312–611 bytes)
```

### 1.3 Name and room join

```
C→S  10 <24-byte name>        // set display name (client truncates to 10 chars)
C→S  04                       // ack / continue
S→C  06 <variable, ~306+ bytes room state>
S→C  13 <90–175 bytes>        // room info / join result
C→S  07 <14 bytes>            // seat/robot/spawn selection
```

Example from a real join:

```
C→S 10 50 72 6f 62 65 42 6f 74 00 ...     // "ProbeBot"
C→S 04
S→C 06 41 57 33 56 51 ...                 // room AW3VQ
C→S 07 00 00 67 01 00 00 01 16 62 c2 95 00 80
                    ^^^^^ robot/team id 359
```

The `0x06` room state contains the room code, host id, seats, display names,
teams, robot ids, and spawn selections. Player records appear in **seat order**
and have this signature:

```
01 <team> <robot-id u16> <class> 00 00 <name-len> <name...>
```

`<team>` is `0` for red and `1` for blue. `<robot-id>` is the robot/team id
(`67 01` = 359 in the default robot; it changes when another robot is selected).
`<class>` is a small robot variant/class byte (2 for the default 359, 0 for
4414); do not require 2.
After the name, the record has padding, a 4-byte value, a 4-byte field ending
in `ff ff`, and a ready byte (`0` = not ready, `1` = ready). The field's leading
bytes vary by seat/alliance (`00 80 ff ff`, `00 00 ff ff`, or `ff ff ff ff`),
and the host record is slightly longer, so locate the `ff ff` + ready-byte pair
rather than assuming a fixed offset (`engine/room06.cjs` does this).
A fresh 4-player room was captured as
seats 0–2 red (`team=0`) and seat 3 blue (`team=1`), matching the blue client's
HUD. The engine parses this with `engine/room06.cjs` and exposes `seats` plus
per-robot `alliance_source: "room"`. The team byte is authoritative; there is no
seat-order fallback. `seat` is the record/seat-order index, not a separate wire
seat id.

The `0x07` seats the joining player; the last `00 80` is part of the selection
(spawn/robot), not yet fully decoded.

### 1.4 Input (C→S, 12 bytes)

```
u8  0x40
u16 tick
u16 reserved (observed 0)
i16 axis1        // forward/back; -1 = full forward, 0x8000 neutral
i16 axis2        // left/right strafe; 0x8000 neutral
i16 axis3        // turn; 0x8000 neutral
u8  actions      // action bitfield
```

Neutral:

```
40 0d 00 00 00 00 80 00 80 00 80 34
```

W held (`axis1` = -1, full forward):

```
40 8d 0c 00 00 ff ff 00 80 00 80 34
```

The **last byte** is the action bitfield. Observed in teleop:

| Action | Bit | Value while held |
| --- | --- | --- |
| intake (LT) | 0 | `0x35` (from neutral `0x34`) |
| shoot (RT) | 1 | `0x36` |
| outtake (LB/RB) | 3 | `0x3c` |

`0x34` is the in-match neutral value; `0x30` appears during the countdown.
The client sends one `0x40` per **120 Hz** simulation tick (measured ~121 Hz in a
live match); `tick` increments each tick. A/B/X/Y do not change the packet. The
client also sends `0x44` pings at about 1 Hz and receives `0x45` echoes.

The engine's virtual standard gamepad maps `x`→axes[0], `y`→-axes[1],
`rotate`→axes[2], intake→buttons[6], shoot→buttons[7], outtake→buttons[4]
(axes[4]/[5] are also set for trigger-axis backends).

Shooting is a trigger; the game auto-aims turreted robots and auto-turns dumper
robots. There is no separate aim axis.

### 1.5 Fuel state (S→C, 1161 bytes)

```
u8   0x42
u32  tick
u16  total fuel // 1..~4300 depending on gamerules
u16  48         // records in this packet
48 × 24 bytes:
  u16 id        // 0..total-1, 1:1 with memory array index
  u16 count     // 1, or >1 for a cluster
  u32 0x00010000
  u32 flags     // 0 normal; 7 seen for a hub cluster
  u16 x, y, z   // fixed point: (v - 0x8000) / 4096 m
  u16 vx, vy, vz// 0x8000 = zero
```

The server cycles through all fuel in 48-record chunks (`id` starts at 0, 48,
96, ... and wraps). It sends chunks continuously; the full set refreshes in
~0.3 s for the default 456 records and scales as `ceil(total/48)/30` seconds
(~3 s at 4,300). The total count is **not fixed**: staged fuel can range from
~135 to ~4,300. Example first record:

```
42 04 00 00 00 c8 01 30 00 00 00
   00 00 01 00 00 00 01 00 00 00 00 00
   25 7a 41 6f 33 81 00 80 00 80 00 80
```

`25 7a` = 31269 → x=-0.366 m, `41 6f` = 28481 → y=-1.047 m, `33 81` = 33075
→ z=+0.075 m. `00 80` = 32768 = zero velocity.

### 1.6 Match/room state (`0x41`, 154–340 bytes)

- `u8 0x41`, `u32 tick`, a float countdown at offset 6 (used before the clock
  starts), then a float match clock at offset 10 (e.g. `c8 09 0f 43` = 143.0 s).
- The match clock starts at **163.0 s**. Verified against the HUD in a full
  match capture:

  | Clock | Substage | Duration |
  | --- | --- | --- |
  | 163 → 143 | auto | 20 s |
  | 143 → 140 | field reset | 3 s |
  | 140 → 130 | transition | 10 s |
  | 130 → 105 | shift 1 | 25 s |
  | 105 → 80 | shift 2 | 25 s |
  | 80 → 55 | shift 3 | 25 s |
  | 55 → 30 | shift 4 | 25 s |
  | 30 → 0 | endgame | 30 s |

- **Hub status** is derived from the clock and the auto scores, following the
  2026 rules: both active in AUTO/TRANSITION/END GAME, both inactive during the
  3 s field reset, and one active during each alliance shift. The alliance that
  scored more AUTO fuel is inactive in SHIFT 1; status alternates after that.
  A tied AUTO is FMS-selected, so the engine reports `hub.active = null` during
  shifts until that selection is known.
- **Scores** (u16, verified against the HUD screenshots):

  ```
  +14  red total score
  +16  blue total score
  +18  red auto score   (freezes when auto ends)
  +28  blue auto score  (freezes when auto ends)
  ```

  Example: during auto the HUD showed RED 1 / BLUE 2 and the packet had
  `14=1, 16=2`; after teleop scoring it showed RED 2 / BLUE 3 with
  `14=2, 16=3`, while `+18/+28` stayed at the auto values. The `+18/+28` fields
  are auto **scores**; if tower points were scored in AUTO they may not equal
  auto fuel. The hub scheduler uses these fields, so pass `--hub-order` when
  the correct SHIFT-1 order is known.
- Driver input works during auto as soon as the clock starts. The 3-second
  countdown is before the match clock; the field reset at 143→140 is a 3-second
  reset window.
- The rest is settings, seat/robot state. The packet grows when
  spectators/players join (154 → 224/228 → 340 bytes).
- This is **not** robot pose state.

### 1.7 Engine binary channel (`--binary`)

The engine's stdout is normally newline-delimited JSON. With `--binary` every
message is framed so that 4,000+ fuel records do not dominate the stream:

```
offset 0  magic "RSB1"
offset 4  u8 framing version (1)
offset 5  u8 kind: 1 = JSON event, 2 = packed fuel
offset 6  u16 reserved (0)
offset 8  u32 payload length
offset 12 u32 state sequence (state/score frames; 0 for other events)
payload
```

The packed-fuel payload mirrors the wasm array:

```
u16 count
u16 record size (7)
u32 reserved
count × 7 bytes: present u8, x u16, y u16, z u16
  x/y/z = (value - 0x8000) / 4096 m; bottom of the fuel, add 0.045 m for z
```

The x/y values in this frame are in the engine's output frame: alliance-normalized
by default, or raw global with `--field-frame`. They are not always the raw wasm
values. The frame omits packet `vx/vy/vz/count/flags`; use JSON mode if those are
needed.

The engine emits the fuel frame immediately before the matching JSON `state`
frame; that state has `"fuel_bin": true` and an empty `fuel` array. The Rust
`Engine` reader attaches the packed fuel to the state. JSON mode (`--binary`
omitted) remains fully compatible.

### 1.8 Other observed packets

```
S→C 48 <u32 tick> <4 × u32 status> <8-byte hash>   // 29 bytes incl. tag
S→C 4b <u32 tick> ... <3 × u16 axes> 34            // 8 or 19 bytes
S→C 43 <u32 tick> <u32>                            // 9 bytes
```

`0x48` looks like per-player status/state hashes; `0x4b` like input/ack. They do
not contain full robot poses.

### 1.9 Chat (`0x14`)

```
C→S  14 <96-byte text>
S→C  14 <24-byte name> <96-byte text> <9-byte tail>   // 130 bytes
```

- All fields are NUL-padded UTF-8. The client sends only the 96-byte text field;
  the server adds the sender name and the 9-byte tail.
- Observed player chat: name set, tail `00 …`. Observed join/system notice: empty
  name, text like `ChatProbe arrived`, tail starts with `03`.
- The server accepts chat on the authoritative room socket. The engine ignores
  `0x14` from auxiliary sockets, truncates outgoing text to 96 bytes without
  splitting UTF-8, and emits `name=""`/`system:true` when the name field is empty.
- Only messages sent after the client joins are delivered; the client does not
  request history.

### 1.10 Room actions (`0x09`)

The watching/bench self-move was observed as:

```
C→S  09 01 00 00 ff
     ^^ ^^ ^^^^^ ^^
     |  |  target? flags?
     |  seat index
     type
```

The server records it as `room_action` `action: "bench"`, `by: "self"`. Player
seat moves use `0x09` too (`action: "seat_move"`); the full target encoding is
not decoded. The engine drives the room UI rather than synthesizing this packet.

### 1.11 Automatic referee

There is no foul packet. The client wasm runs the automatic referee and keeps
the call log and team counters in the heap (see `FOULS.md` for the layout and
the live capture). The engine scans for the log and exposes it as
`state.fouls` plus `foul` events; the CLI prints one line per call.

The `0x41` frame carries the scores but not the foul counters. Its decimal
offsets 20/22/24/26 are a separate counter block and must not be read as
minor/major.

The live pin ring is a per-robot float in the heap robot record (name `+0x00`,
robot id `+0x18`, timers `+0x68`/`+0x74`). Every client has the record, so the
ring is visible to the pinner, victim, and spectators. The 3 s countdown is a
**build-specific** absolute address: `0x27094C` in `b654373` and `0x27154C` in
`2fc795a` (BSS/heap addresses shift `+0xc00` in `2fc795a` because static notice
text grew). The engine uses its build-shift table and memory bound and falls
back to `countdown: null` rather than trusting an unknown build. See
`FOULS.md`.

## 2. Wasm memory map

Addresses are examples from one run; heap layout shifts between runs. Use
signature scanning, not fixed addresses.

### 2.1 Fuel array

- `total` comes from the `0x42` packet header (1..~4300). There are two
  ID-ordered arrays with `total` records each.
- The 7-byte start/presence table has been found at `0x56ff37`, `0x570f23`,
  `0x570487`, etc. The base moves with heap layout and may move when the fuel
  count changes.
- The 6-byte live array was verified at `0x5bd210` in build `b654373`; scan for
  it rather than hardcoding the address.

Live simulation array (preferred; 6 bytes per record):

```
u16 x             // (v - 0x8000) / 4096
u16 y
u16 z             // bottom; add ~0.045 m for centre
```

Start/presence table (7 bytes per record; fallback and presence/count):

```
u8  present       // 0/1
u16 x             // (v - 0x8000) / 4096
u16 y
u16 z             // bottom; add ~0.045 m for centre
```

- The game keeps **two copies**: the live 6-byte simulation array and the
  7-byte start/presence table. At match start they agree. Only the 6-byte
  array's positions change as fuel is pushed or collected.
- Locate the live array at match start from a **present** `0x42` record: use
  its raw `x,y` as a 4-byte pattern, scan memory, set `base = hit - id*6`, and
  validate 5–8 probes with `|x - p.x| <= 3`, `|y - p.y| <= 3`,
  `|(z + 184) - p.z| <= 5`. `0x42` absent records are not ground-absence
  evidence, and the packet alone only shows airborne/pushed fuel.
- Re-verify the cached base every ~2 s against up to 5 present records. Moving
  fuel lags the packet, so the re-check uses a lag-tolerant gate and majority
  match; relocate after two mismatching sweeps.
- Fallback: if the live array is not found, use the 7-byte table's positions
  and its `present`/`count`. A full-heap scan for 64 consecutive table records
  (`present ∈ {0,1}`, `z` in `[30000, 40000]`) plus packet correlation remains
  available for counts above 2,048.
- The packet id equals the array index (id 0 → record 0). The engine emits
  `fuel_count`, `fuel_ok`, `fuel_source`, and all `count` records, merging packet
  velocities/flags in JSON mode.

### 2.2 Player state struct

- The display name is a 32-byte zero-padded field. The live copy is preceded by
  a `0x01` byte.
- Pose fields, relative to the **start of the name string**:

```
+0x1b  f32 x
+0x1f  f32 y
+0x23  f32 chassis heading/yaw (radians, wraps ±π)
+0x27  f32  \
+0x2b  f32   > small values; likely velocities/derived state
+0x2f  f32  /
+0x33  f32 0
+0x37  f32 0
+0x3b  u32 1
+0x3f  f32 turret heading (radians)
+0x43  f32 z (chassis height; near 0)
+0x47  f32 small (also near 0)
+0x4b  u32 hopper fuel
+0x4f  f32 shot timer
+0x56  u8  flags; bit 6 = intake active
+0x57  f32 1.0
```

Example (headless match, `HeadBot` at `0x1f5c45`):

```
name+0x1b = -4.6725   (x, spawn)
name+0x1f =  3.4012   (y, spawn)
name+0x23 =  0.0      (chassis heading)
name+0x3f = -1.1787   (turret heading)
```

After driving:

```
x = -0.4478, y = 3.4013, chassis heading = 0.0, turret heading = -3.1172
```

There are many copies (room UI, telemetry, replay, network). Two copies matter:

- **Acked/player copy** at `0x1f5c45` (pose `0x1f5c60`), preceded by `0x01`,
  updates at **~15 Hz**.
- **Predicted/render copy** at `0x512a49` (pose `0x512a64`), same layout and
  `1.0` signature, updates at **~48 Hz**. The engine prefers this copy
  (`pose_source: "predicted"`) and falls back to the acked copy. The predicted
  copy was observed in `0x500000..0x530000` (`0x500c00..0x530c00` in
  `2fc795a`); this is a fixed-range heuristic shifted by the build's memory
  shift, and cache hits verify the name field. If the render region moves, the
  engine reports `acked` rather than guessing.

The earlier "lag" was input sent before the match clock started. The engine
exposes `me`/`is_me` by username. Alliance comes from the `0x06` seat team flag
(`alliance_source: "room"`); the spawn-x heuristic is only a fallback. Poses in
the raw memory/packets are global field coordinates; the engine rotates them
into the driver/alliance frame by default (`--field-frame` keeps raw global).
See `SURVEY.md` §4.2.

`+0x23` was previously labeled `z`; a turn trace showed it sweeping a full
circle while the chassis rotated, while `+0x3f` stayed near the auto-aim target.
The chassis height is near zero at `+0x43`/`+0x47`.

### Robot definitions in the heap

Robot stats are a sorted array of **0x384-byte records** in the
`0x400000..0x420000` heap region for build `b654373`
(`0x400c00..0x420c00` in `2fc795a`, `+0xc00`):

```
+0x00  u32 robot/team id
+0x20  f32 speed-related
+0x24  f32 speed (m/s)
+0x30  f32 fire/accel-related
+0x34  u32 hopper capacity (0..600)
+0x38  f32 fire rate
+0x3c  f32 shoot-on-move fraction
+0x54  f32 intake rate
```

Some ids have two records (e.g. 359 -> 55 and 40; 2910 -> 50 (V2) and 20). The
`0x06` record's class byte (the byte after the robot id) selects the variant:
`0`/`1` = first record, `2`/`3` = second. The engine uses that class to return
the actual capacity.

### 2.3 Match/room state in memory

The `0x06`/`0x41` data is also mirrored in the heap near the player state. We
found `HeadBot` at `0x56feda`, the match clock float at `0x56fe6c`, and the fuel
array at `0x56ff37`. This is useful for scanning if the packet capture is
unavailable, but the socket packets are cleaner.

## 3. Headless UI coordinates (1280×720)

The game lays out differently at 1280×800 (menu moves to the left). Use 1280×720
for the headless engine.

### Title/menu

- Dismiss title: `Space`.
- Multiplayer button: `(1070, 244)`.

### Name prompt

- Name text box: `(640, 270)`; use `rb_tap_text_box(0, 640, 270)` then
  `rb_type_text("name")`.
- Continue: `(640, 326)`.

### Room list

- Name box: `(90..346, 126..170)`.
- `SIGN IN`: `(352..468, 126..170)`.
- `CREATE A ROOM`: `(90..468, 174..222)`; center `(280, 198)`.
- Room code box: `(90..346, 252..296)`; use text box index 1.
- `JOIN`: `(352..468, 252..296)`; center `(410, 274)`.
- `BACK`: `(24..144, 655..698)`.

### Room

- Robot dropdown: around `(274, 267)`.
- `RANDOMIZE`: `(265..465, 596..642)`.
- Bottom buttons, y=665..710:
  - `LEAVE` (24..264)
  - `SWITCH ROBOTS` (275..515)
  - `READY` (526..766); center `(646, 688)`
  - `SETTINGS` (777..1017)
  - `START MATCH` (1028..1268); center `(1150, 688)`
- Start-with-unready dialog: `START ANYWAY` at `(640, 372)` at 1280×720; verify
  the current screenshot if the layout changes.
- Player cards: red `redC`/`red0` `(100, 272)`, `red1` `(100, 332)`, `red2`
  `(100, 392)`, `redHP` `(100, 452)`; blue uses x≈535. Click your own card to
  select it; the room then reveals `WATCHING <n>` below `SIDELINE`.
- Slot moves (after selecting your card): player seats use the card target;
  `WATCHING`/`spectator` is `(215, 610)`; `SIDELINE`/`referee` is `(190, 530)`
  and is host-only. Seat moves are `0x09` `seat_move`; the watching move is
  `action: "bench"`. The server records the actor as `by: "self"` or
  `by: "host"`.
- Room seats compact toward the front of each team. A request for a higher empty
  row (for example `red2` with fewer than two red teammates ahead) can resolve
  to a lower row; the engine logs that as unavailable/compacted and continues.
- Room chat: click the `CHAT` tab `(1150, 188)`, click the input `(900, 620)`,
  type, then press Enter or click `SEND` `(1217, 620)`. Chat is `0x14`; see §1.9.

### Text API exports

UI/text-related wasm exports observed (there are many other `rb_*` exports for
video, replays, HTTP, and push):

```
rb_set_clipboard(str)
rb_type_text(str)
rb_type_erase(n)
rb_text_command(cmd)
rb_tap_text_box(index, x, y)
rb_field_typed(index, kind, value)
rb_notice(str, str, int)
rb_wheel(dy, mode)
```

`rb_type_text` is the one used by the in-game name/room-code boxes.

## 4. Historical engine API proposal (superseded by docs/API.md)

JSON lines on stdin/stdout (debug logs go to stderr). The Rust CLI spawns one
engine per bot.

Engine → CLI:

```json
{"type":"ready","build":"b654373"}
{"type":"room","code":"URUQM","host":true,"seated":true,"role":"driver"}
{"type":"match","phase":"auto","time":153.2}
{"type":"state","seq":123,"t":12.34,
 "robots":[{"name":"MyBot","team":359,"alliance":"red","x":-4.67,"y":3.40,
            "z":0.1,"heading":-1.18,"vx":0.0,"vy":0.0,"vz":0.0,"yawRate":0.0}],
 "fuel":[{"id":0,"x":-0.37,"y":-1.05,"z":0.075,"present":true}, ...]}
```

CLI → engine:

```json
{"type":"input","x":0.0,"y":1.0,"rotate":0.0,"intake":false,"shoot":false}
{"type":"ready"}
{"type":"start"}
{"type":"leave"}
```

This section is retained as history. The implemented API is in `docs/API.md`:
alliance-normalized coordinates, virtual gamepad controls, binary fuel frames,
hub/hopper state, and the Rust `Engine` wrapper.

## 5. Versioning

The page hardcodes the build hash:

```html
var BUILD="2fc795a", Module={locateFile:...}
```

and the wasm handshake contains `DUBR` + the same hash. `engine/prepare.mjs`
parses the page, downloads the matching `index.js`/`index.wasm`, records their
SHA-256 hashes, and writes `build.json` last. The engine verifies those hashes,
checks the tracked `engine/trusted_build.json` pin (both asset hashes and the
build), and compares the cached `BUILD` with the live page; any mismatch or
fetch failure exits 3. The trusted pin is deliberately not updated by
`prepare.mjs`. The one exception is `--server`: a local server that does not serve the
HTML page soft-skips the live check (`ok:true, skipped:true`), because local
WebSocket-only test servers are expected. Pass `--no-build-check` explicitly
when running fully offline. The observed `0x21 00 01 00 00` carries only protocol version 1; the
hello carries the build hash, but no separate build-mismatch packet has been
observed.
