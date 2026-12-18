//! Headless engine process wrapper and the public state/input API.
//!
//! The engine is the Node harness in `engine/headless.cjs`. It speaks JSON lines:
//! engine -> CLI: `ready`, `room`, `match`, `state`, `pong`
//! CLI -> engine: `input`, `ready`, `start`, `leave`, `quit`, `ping`.

use serde::{Deserialize, Serialize};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, SyncSender};
use std::thread;
use std::time::{Duration, Instant};

#[derive(Debug, Clone)]
pub struct EngineOptions {
    pub engine: PathBuf,
    pub code: Option<String>,
    pub username: String,
    pub create: bool,
    pub start: bool,
    pub spawn: Option<String>,
    pub emit_hz: u32,
    pub asset_dir: Option<PathBuf>,
    pub debug: bool,
    pub gamepad: bool,
    pub fuel: Option<String>,
    /// Optional hopper capacity for the selected robot (0..65535).
    pub hopper_capacity: Option<u16>,
    /// Optional robot/team id to select in the room before ready.
    pub robot: Option<u16>,
    /// Room slot to take after joining (`redC`/`red0`, `red1`, `red2`,
    /// `redHP`, `blueC`/`blue0`, `blue1`, `blue2`, `blueHP`, `referee`,
    /// `spectator`). None joins normally.
    pub slot: Option<String>,
    pub server: Option<String>,
    pub binary: bool,
    pub field_frame: bool,
    pub hub_order: Option<String>,
    pub expect_build: Option<String>,
    pub no_build_check: bool,
    /// Test-only: allow a room whose 0x06 access is not PRIVATE or FRIENDS.
    pub allow_public: bool,
}

impl EngineOptions {
    pub fn new(engine: impl Into<PathBuf>, username: impl Into<String>) -> Self {
        Self {
            engine: engine.into(),
            code: None,
            username: username.into(),
            create: false,
            start: false,
            spawn: None,
            emit_hz: 10,
            asset_dir: None,
            debug: false,
            gamepad: true,
            fuel: None,
            hopper_capacity: None,
            robot: None,
            slot: None,
            server: None,
            binary: true,
            field_frame: false,
            hub_order: None,
            expect_build: None,
            no_build_check: false,
            allow_public: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Robot {
    pub name: String,
    #[serde(default)]
    pub is_me: bool,
    #[serde(default = "default_unknown")]
    pub alliance: String,
    /// "room" when decoded from the 0x06 seat records, "spawn" for the fallback.
    #[serde(default)]
    pub alliance_source: String,
    pub x: f32,
    pub y: f32,
    pub z: f32,
    pub heading: f32,
    /// Turret yaw in radians (chassis heading is `heading`).
    #[serde(default)]
    pub turret_heading: f32,
    #[serde(default)]
    pub vx: f32,
    #[serde(default)]
    pub vy: f32,
    #[serde(default)]
    pub vz: f32,
    #[serde(default, rename = "yawRate")]
    pub yaw_rate: f32,
    #[serde(default)]
    pub pose_source: String,
    /// Local hopper fuel count (u32 at name+0x4b in the player struct).
    #[serde(default)]
    pub hopper_fuel: Option<u16>,
    /// Intake flag (bit 6 of the byte at name+0x56).
    #[serde(default)]
    pub intake_active: Option<bool>,
    /// True when the engine reused the last known pose because a fresh read failed.
    #[serde(default)]
    pub stale: bool,
}

impl Robot {
    pub fn is_blue(&self) -> bool {
        self.alliance.eq_ignore_ascii_case("blue")
    }

    /// Convert a global field vector into the driver/control frame used by `Input`.
    /// Red drives with the field axes; blue is rotated 180 degrees. Validate this
    /// against a blue client when possible (see docs/SURVEY.md §4.2).
    pub fn field_to_driver(&self, x: f32, y: f32) -> (f32, f32) {
        if self.is_blue() { (-x, -y) } else { (x, y) }
    }

    pub fn driver_to_field(&self, x: f32, y: f32) -> (f32, f32) {
        self.field_to_driver(x, y)
    }

    /// Alliance-relative heading if the game exposes a global heading.
    pub fn alliance_heading(&self) -> f32 {
        if self.is_blue() {
            let mut h = self.heading + std::f32::consts::PI;
            while h > std::f32::consts::PI {
                h -= 2.0 * std::f32::consts::PI;
            }
            while h < -std::f32::consts::PI {
                h += 2.0 * std::f32::consts::PI;
            }
            h
        } else {
            self.heading
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HubStatus {
    /// Our hub status. `None` during alliance shifts when AUTO was tied.
    #[serde(default)]
    pub active: Option<bool>,
    #[serde(default)]
    pub red_active: Option<bool>,
    #[serde(default)]
    pub blue_active: Option<bool>,
    /// True when red's hub is inactive in SHIFT 1 (red won AUTO).
    #[serde(default)]
    pub red_inactive_first: Option<bool>,
    /// "auto" | "field_reset" | "transition" | "shift1".."shift4" |
    /// "endgame" | "end" | "unknown"
    #[serde(default = "default_unknown")]
    pub phase: String,
    /// "auto_score" | "tie" | "forced" | "unknown"
    #[serde(default = "default_unknown")]
    pub source: String,
}

impl Default for HubStatus {
    fn default() -> Self {
        Self {
            active: None,
            red_active: None,
            blue_active: None,
            red_inactive_first: None,
            phase: default_unknown(),
            source: default_unknown(),
        }
    }
}

/// A state or a non-state event, for callers that need to observe errors/WS
/// closes while consuming states.
#[derive(Debug)]
pub enum NextState {
    State(GameState),
    Event(EngineEvent),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Fuel {
    pub id: u16,
    pub x: f32,
    pub y: f32,
    pub z: f32,
    #[serde(default)]
    pub present: bool,
    #[serde(default)]
    pub vx: Option<f32>,
    #[serde(default)]
    pub vy: Option<f32>,
    #[serde(default)]
    pub vz: Option<f32>,
    #[serde(default)]
    pub count: Option<u16>,
    #[serde(default)]
    pub flags: Option<u32>,
}

fn default_frame() -> String {
    "unknown".to_string()
}

fn default_unknown() -> String {
    "unknown".to_string()
}

fn deserialize_alliance<'de, D>(deserializer: D) -> Result<String, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let value = Option::<String>::deserialize(deserializer)?;
    Ok(value.unwrap_or_else(|| "unknown".to_string()))
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct FoulCounts {
    #[serde(default)]
    pub minor: u32,
    #[serde(default)]
    pub major: u32,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct FoulsState {
    #[serde(default)]
    pub red: FoulCounts,
    #[serde(default)]
    pub blue: FoulCounts,
    /// Number of calls in the engine's foul log.
    #[serde(default)]
    pub count: u32,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PinRecord {
    #[serde(default)]
    pub t38: f32,
    #[serde(default)]
    pub t60: f32,
    #[serde(default)]
    pub t68: f32,
    #[serde(default)]
    pub t74: f32,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PinState {
    /// True while the ring/pin episode is live (not necessarily touching).
    #[serde(default)]
    pub active: bool,
    /// "active" (ring live), "pending" (ring drained, residual timer held),
    /// "inactive", or "unknown" when the countdown is unavailable.
    #[serde(default)]
    pub state: String,
    /// The game's cumulative pin timer for the pinner.
    #[serde(default)]
    pub seconds: f32,
    /// Held pin timer (`+0x74`) that does not drain on release.
    #[serde(default)]
    pub pending_seconds: f32,
    /// The game's 3 s countdown (3.0 -> 0.0, resets while pinned).
    #[serde(default)]
    pub countdown: Option<f32>,
    /// Ring fill (`3 - countdown`).
    #[serde(default)]
    pub fill: Option<f32>,
    /// Seconds until the next 3 s interval boundary. This is an estimate; the
    /// auto-referee only assesses a foul while the robots are in active contact.
    #[serde(default)]
    pub next_interval_in: f32,
    /// Completed 3 s intervals of the cumulative timer, not actual calls.
    #[serde(default)]
    pub intervals: u32,
    #[serde(default)]
    pub distance: f32,
    /// The opponent robot, when the pair is resolved.
    #[serde(default)]
    pub robot: Option<String>,
    #[serde(default)]
    pub team_id: Option<u16>,
    #[serde(default)]
    pub alliance: Option<String>,
    /// Raw per-robot timers from the robot records, keyed by name.
    #[serde(default)]
    pub timers: std::collections::BTreeMap<String, f32>,
    /// Full record timer fields for the selected pair, keyed by name.
    #[serde(default)]
    pub raw: std::collections::BTreeMap<String, PinRecord>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GameState {
    pub seq: u64,
    #[serde(default)]
    pub me: Option<Robot>,
    #[serde(default)]
    pub fuel_count: Option<u16>,
    pub t: f64,
    pub phase: String,
    #[serde(default)]
    pub time: Option<f64>,
    #[serde(default)]
    pub robots: Vec<Robot>,
    #[serde(default)]
    pub fuel: Vec<Fuel>,
    /// Detail phase from the 0x41 match clock.
    #[serde(default)]
    pub substage: String,
    /// Seconds remaining in the match (same as `time`).
    #[serde(default)]
    pub time_remaining: Option<f64>,
    /// Seconds until the next substage boundary.
    #[serde(default)]
    pub substage_remaining: Option<f64>,
    #[serde(default)]
    pub red_score: u16,
    #[serde(default)]
    pub blue_score: u16,
    #[serde(default)]
    pub auto_red_score: u16,
    #[serde(default)]
    pub auto_blue_score: u16,
    /// Server protocol version from 0x21.
    #[serde(default)]
    pub protocol: Option<u8>,
    #[serde(default)]
    pub ws_open: u32,
    #[serde(default)]
    pub ws_closed: u32,
    /// "alliance" (default, identical for red and blue) or "field".
    #[serde(default = "default_frame")]
    pub frame: String,
    /// Our alliance for diagnostics; bots should not need it in alliance frame.
    #[serde(default = "default_unknown", deserialize_with = "deserialize_alliance")]
    pub alliance: String,
    /// Our robot's hopper fuel count, if the player struct is readable.
    #[serde(default)]
    pub hopper_fuel: Option<u16>,
    /// Robot hopper capacity, if supplied by the caller (`--hopper-capacity`).
    #[serde(default)]
    pub hopper_capacity: Option<u16>,
    /// Our intake flag.
    #[serde(default)]
    pub intake_active: Option<bool>,
    #[serde(default)]
    pub hub: HubStatus,
    /// True when `fuel` was delivered on the binary channel (fuel is empty).
    #[serde(default)]
    pub fuel_bin: bool,
    /// False when the engine knows `fuel_count` but could not read the array.
    #[serde(default)]
    pub fuel_ok: bool,
    /// "packet"/"scan" for the live 6-byte array, "table" for the 7-byte
    /// start/presence fallback.
    #[serde(default)]
    pub fuel_source: Option<String>,
    /// Automatic-referee counters, when the wasm foul log is readable.
    #[serde(default)]
    pub fouls: Option<FoulsState>,
    /// Derived live pin timer for the closest opposing pair.
    #[serde(default)]
    pub pin: Option<PinState>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Input {
    #[serde(default)]
    pub x: f32,
    #[serde(default)]
    pub y: f32,
    #[serde(default)]
    pub rotate: f32,
    #[serde(default)]
    pub intake: bool,
    #[serde(default)]
    pub outtake: bool,
    #[serde(default)]
    pub shoot: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Seat {
    pub seat: u32,
    pub name: String,
    /// Robot/team id from the 0x06 record (359 in the default robot).
    #[serde(default)]
    pub robot_id: u16,
    /// Robot variant/class byte from 0x06 (0/2; V2 variants use 2).
    #[serde(default)]
    pub robot_class: u8,
    #[serde(default)]
    pub team_flag: u8,
    pub alliance: String,
    /// Per-seat ready flag from 0x06 (None if the marker was not found).
    #[serde(default)]
    pub ready: Option<bool>,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "type")]
pub enum EngineEvent {
    #[serde(rename = "ready")]
    Ready { build: Option<String> },
    #[serde(rename = "room")]
    Room {
        code: String,
        host: bool,
        seated: bool,
        role: Option<String>,
        #[serde(default)]
        seats: Vec<Seat>,
        /// Present in newer engines: true while a match is running.
        #[serde(default)]
        match_active: Option<bool>,
    },
    #[serde(rename = "seats")]
    Seats { code: String, seats: Vec<Seat> },
    #[serde(rename = "match")]
    Match {
        phase: String,
        #[serde(default)]
        substage: String,
        time: Option<f64>,
        #[serde(default)]
        seats: Vec<Seat>,
    },
    #[serde(rename = "state")]
    State(GameState),
    #[serde(rename = "build")]
    Build {
        build: String,
        #[serde(default)]
        server_build: Option<String>,
        #[serde(default)]
        ok: Option<bool>,
    },
    #[serde(rename = "protocol")]
    Protocol { version: Option<u8> },
    #[serde(rename = "chat")]
    Chat {
        #[serde(default)]
        name: String,
        text: String,
        #[serde(default)]
        system: bool,
        #[serde(default)]
        kind: u8,
    },
    /// One automatic-referee call. `rule` is `G403`, `G418`, or `G420`.
    #[serde(rename = "foul")]
    Foul {
        /// Match clock at the call (seconds remaining).
        #[serde(default)]
        clock: f64,
        rule: String,
        /// "minor" or "major".
        severity: String,
        /// Robot index in seat order, 0..5.
        #[serde(default)]
        robot_index: u8,
        #[serde(default)]
        name: Option<String>,
        #[serde(default)]
        team_id: Option<u16>,
        #[serde(default)]
        alliance: Option<String>,
    },
    #[serde(rename = "score")]
    Score {
        #[serde(default)]
        red: u16,
        #[serde(default)]
        blue: u16,
        #[serde(default)]
        auto_red: u16,
        #[serde(default)]
        auto_blue: u16,
    },
    #[serde(rename = "error")]
    Error {
        error: String,
        #[serde(default)]
        detail: Option<String>,
        /// Extra diagnostics such as build hashes, server version, or file.
        #[serde(flatten)]
        extra: serde_json::Map<String, serde_json::Value>,
    },
    #[serde(rename = "ws")]
    Ws {
        state: String,
        #[serde(default)]
        id: Option<u32>,
        #[serde(default)]
        code: Option<u16>,
        #[serde(default)]
        reason: Option<String>,
        #[serde(default)]
        url: Option<String>,
        #[serde(default)]
        room: Option<bool>,
        #[serde(default)]
        was_clean: Option<bool>,
    },
    #[serde(rename = "heartbeat")]
    Heartbeat {
        #[serde(default)]
        t: f64,
        #[serde(default)]
        ws_open: u32,
        #[serde(default)]
        ws_closed: u32,
    },
    #[serde(rename = "pong")]
    Pong { t: f64 },
    /// Synthetic event returned by `next_event_timeout`; never sent by the engine.
    #[serde(rename = "__timeout")]
    Timeout,
    #[serde(other)]
    Other,
}

pub struct Engine {
    child: Child,
    stdin: Option<ChildStdin>,
    rx: Receiver<std::io::Result<EngineEvent>>,
    _reader: thread::JoinHandle<()>,
}

fn read_frame<R: std::io::Read>(
    stdout: &mut BufReader<R>,
) -> std::io::Result<Option<(u8, u32, Vec<u8>)>> {
    use std::io::Read;
    let mut hdr = [0u8; 16];
    let mut read = 0;
    while read < hdr.len() {
        let n = stdout.read(&mut hdr[read..])?;
        if n == 0 {
            if read == 0 {
                return Ok(None);
            }
            return Err(std::io::Error::new(
                std::io::ErrorKind::UnexpectedEof,
                format!("truncated engine frame header ({read}/16 bytes)"),
            ));
        }
        read += n;
    }
    if &hdr[0..4] != b"RSB1" {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            format!("bad engine frame magic: {:02x?}", &hdr[0..4]),
        ));
    }
    if hdr[4] != 1 {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            format!("unsupported engine framing version: {}", hdr[4]),
        ));
    }
    let kind = hdr[5];
    if kind != 1 && kind != 2 {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            format!("unknown engine frame kind: {kind}"),
        ));
    }
    let len = u32::from_le_bytes([hdr[8], hdr[9], hdr[10], hdr[11]]) as usize;
    if len > 16 * 1024 * 1024 {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            format!("engine frame too large: {len} bytes"),
        ));
    }
    let seq = u32::from_le_bytes([hdr[12], hdr[13], hdr[14], hdr[15]]);
    let mut payload = vec![0u8; len];
    stdout.read_exact(&mut payload)?;
    Ok(Some((kind, seq, payload)))
}

fn read_next_event<R: std::io::Read>(
    stdout: &mut BufReader<R>,
    binary: bool,
    pending_fuel: &mut Vec<Fuel>,
    pending_fuel_seq: &mut Option<u32>,
) -> std::io::Result<Option<EngineEvent>> {
    loop {
        if binary {
            let Some((kind, seq, payload)) = read_frame(stdout)? else {
                return Ok(None);
            };
            match kind {
                2 => {
                    *pending_fuel = decode_fuel(&payload)?;
                    *pending_fuel_seq = Some(seq);
                }
                1 => {
                    let line = String::from_utf8_lossy(&payload);
                    match serde_json::from_str::<EngineEvent>(&line) {
                        Ok(EngineEvent::State(mut state)) => {
                            if state.fuel_bin {
                                if *pending_fuel_seq != Some(state.seq as u32) {
                                    return Err(std::io::Error::new(
                                        std::io::ErrorKind::InvalidData,
                                        format!(
                                            "fuel frame sequence mismatch for state {}",
                                            state.seq
                                        ),
                                    ));
                                }
                                state.fuel = std::mem::take(pending_fuel);
                                if state.fuel_ok {
                                    state.fuel_ok = state
                                        .fuel_count
                                        .map(|c| c as usize == state.fuel.len())
                                        .unwrap_or(false);
                                }
                                *pending_fuel_seq = None;
                            }
                            return Ok(Some(EngineEvent::State(state)));
                        }
                        Ok(event) => return Ok(Some(event)),
                        Err(err) => {
                            return Err(std::io::Error::new(
                                std::io::ErrorKind::InvalidData,
                                format!("malformed engine frame: {err}: {line}"),
                            ));
                        }
                    }
                }
                _ => {}
            }
        } else {
            let mut line = String::new();
            let n = stdout.read_line(&mut line)?;
            if n == 0 {
                return Ok(None);
            }
            let line = line.trim();
            if line.is_empty() {
                continue;
            }
            match serde_json::from_str::<EngineEvent>(line) {
                Ok(event) => return Ok(Some(event)),
                Err(err) => {
                    return Err(std::io::Error::new(
                        std::io::ErrorKind::InvalidData,
                        format!("malformed engine line: {err}: {line}"),
                    ));
                }
            }
        }
    }
}

fn reader_loop(
    mut stdout: BufReader<ChildStdout>,
    binary: bool,
    tx: SyncSender<std::io::Result<EngineEvent>>,
) {
    let mut pending_fuel = Vec::new();
    let mut pending_fuel_seq = None;
    loop {
        match read_next_event(
            &mut stdout,
            binary,
            &mut pending_fuel,
            &mut pending_fuel_seq,
        ) {
            Ok(Some(event)) => {
                if tx.send(Ok(event)).is_err() {
                    break;
                }
            }
            Ok(None) => break,
            Err(err) => {
                let _ = tx.send(Err(err));
                break;
            }
        }
    }
}

fn validate_option_value(name: &str, value: &str) -> std::io::Result<()> {
    if value.is_empty() || value != value.trim() || value.starts_with('-') {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            format!("invalid {name}: must be non-empty, trimmed, and not start with '-'"),
        ));
    }
    Ok(())
}

pub fn validate_server(value: &str) -> Result<(), String> {
    if value.is_empty() || value != value.trim() || value.starts_with('-') {
        return Err("server must be a non-empty host:port value".into());
    }
    let (host, port) = if let Some(rest) = value.strip_prefix('[') {
        let (host, port) = rest
            .split_once("]:")
            .ok_or_else(|| "server IPv6 must be [addr]:port".to_string())?;
        if host.parse::<std::net::Ipv6Addr>().is_err() {
            return Err("server IPv6 address is invalid".into());
        }
        (host, port)
    } else {
        let (host, port) = value
            .split_once(':')
            .ok_or_else(|| "server must be HOST:PORT".to_string())?;
        if host.contains(':') {
            return Err("server IPv6 must be bracketed as [addr]:port".into());
        }
        (host, port)
    };
    if host.is_empty()
        || (!value.starts_with('[')
            && !host
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-' || b == b'_'))
        || port.is_empty()
        || port.contains(']')
        || !port.bytes().all(|b| b.is_ascii_digit())
        || port.parse::<u16>().map(|p| p == 0).unwrap_or(true)
    {
        return Err("server must be HOST:PORT (bracket IPv6 as [addr]:port)".into());
    }
    Ok(())
}

fn validate_options(opts: &EngineOptions) -> std::io::Result<()> {
    if opts.username.is_empty()
        || opts.username != opts.username.trim()
        || opts.username.len() > 10
        || opts.username.starts_with('-')
        || !opts.username.bytes().all(|b| (0x20..=0x7e).contains(&b))
    {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "username must be 1-10 printable ASCII characters",
        ));
    }
    let engine_path = opts.engine.to_string_lossy();
    if engine_path.trim().is_empty()
        || engine_path != engine_path.trim()
        || engine_path.starts_with('-')
    {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "engine path must be non-empty and not start with '-'",
        ));
    }
    if opts.emit_hz < 1 || opts.emit_hz > 60 {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "emit_hz must be 1..60",
        ));
    }
    if let Some(code) = &opts.code {
        if code.len() != 5 || !code.bytes().all(|b| b.is_ascii_alphanumeric()) {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "room code must be 5 alphanumeric characters",
            ));
        }
    }
    if let Some(spawn) = &opts.spawn {
        validate_option_value("spawn", spawn)?;
    }
    if let Some(fuel) = &opts.fuel {
        validate_option_value("fuel", fuel)?;
        let normalized = fuel.strip_suffix('%').unwrap_or(fuel);
        if !["25", "50", "75", "100", "125", "150"].contains(&normalized) {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "fuel must be one of 25, 50, 75, 100, 125, 150",
            ));
        }
    }
    if let Some(server) = &opts.server {
        validate_server(server)
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidInput, e))?;
    }
    if let Some(build) = &opts.expect_build {
        validate_option_value("expect-build", build)?;
    }
    if let Some(hub) = &opts.hub_order {
        validate_option_value("hub-order", hub)?;
        if !matches!(hub.as_str(), "red" | "blue" | "r" | "b" | "R" | "B") {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "hub-order must be red or blue",
            ));
        }
    }
    if opts.code.is_none() && !opts.create {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "pass code or create in EngineOptions",
        ));
    }
    if opts.code.is_some() && opts.create {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "code and create are mutually exclusive",
        ));
    }
    Ok(())
}

impl Engine {
    pub fn spawn(opts: &EngineOptions) -> std::io::Result<Self> {
        validate_options(opts)?;
        let mut cmd = Command::new("node");
        cmd.arg(&opts.engine);
        let engine_path = opts.engine.to_string_lossy();
        if engine_path.trim().is_empty()
            || engine_path != engine_path.trim()
            || engine_path.starts_with('-')
        {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "engine path must be non-empty and not start with '-'",
            ));
        }
        if opts.emit_hz < 1 || opts.emit_hz > 60 {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "emit_hz must be 1..60",
            ));
        }
        if let Some(code) = &opts.code {
            cmd.arg("--code").arg(code);
        }
        cmd.arg("--username").arg(&opts.username);
        if opts.create {
            cmd.arg("--create");
        }
        if opts.start {
            cmd.arg("--start");
        }
        if let Some(spawn) = &opts.spawn {
            cmd.arg("--spawn").arg(spawn);
        }
        if opts.debug {
            cmd.arg("--debug");
        }
        if opts.gamepad {
            cmd.arg("--gamepad");
        }
        if let Some(fuel) = &opts.fuel {
            cmd.arg("--fuel").arg(fuel);
        }
        if let Some(cap) = opts.hopper_capacity {
            cmd.arg("--hopper-capacity").arg(cap.to_string());
        }
        if let Some(robot) = opts.robot {
            cmd.arg("--robot").arg(robot.to_string());
        }
        if let Some(slot) = &opts.slot {
            cmd.arg("--slot").arg(slot);
        }
        if let Some(server) = &opts.server {
            cmd.arg("--server").arg(server);
        }
        if opts.binary {
            cmd.arg("--binary");
        }
        if opts.field_frame {
            cmd.arg("--field-frame");
        }
        if let Some(order) = &opts.hub_order {
            cmd.arg("--hub-order").arg(order);
        }
        if let Some(build) = &opts.expect_build {
            cmd.arg("--expect-build").arg(build);
        }
        if opts.no_build_check {
            cmd.arg("--no-build-check");
        }
        if opts.allow_public {
            cmd.arg("--allow-public");
        }
        cmd.arg("--exit-on-stdin-close");
        cmd.arg("--emit-hz").arg(opts.emit_hz.to_string());
        if let Some(dir) = &opts.asset_dir {
            cmd.env("RB_ASSET_DIR", dir);
        }
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit());

        let mut child = cmd.spawn()?;
        let stdin = Some(child.stdin.take().expect("piped stdin"));
        let stdout = BufReader::new(child.stdout.take().expect("piped stdout"));
        let (tx, rx) = mpsc::sync_channel(256);
        let binary = opts.binary;
        let reader = thread::spawn(move || reader_loop(stdout, binary, tx));
        Ok(Self {
            child,
            stdin,
            rx,
            _reader: reader,
        })
    }

    pub fn send(&mut self, value: &serde_json::Value) -> std::io::Result<()> {
        let stdin = self.stdin.as_mut().ok_or_else(|| {
            std::io::Error::new(std::io::ErrorKind::BrokenPipe, "engine stdin is closed")
        })?;
        serde_json::to_writer(&mut *stdin, value)?;
        stdin.write_all(b"\n")?;
        stdin.flush()
    }

    /// Send a room/match chat message. The engine adds the 0x14 framing and
    /// truncates the text to the client's 96-byte field.
    pub fn send_chat(&mut self, text: &str) -> std::io::Result<()> {
        self.send(&serde_json::json!({"type": "chat", "text": text}))
    }

    pub fn send_input(&mut self, input: &Input) -> std::io::Result<()> {
        let value = serde_json::json!({
            "type": "input",
            "x": input.x,
            "y": input.y,
            "rotate": input.rotate,
            "intake": input.intake,
            "outtake": input.outtake,
            "shoot": input.shoot,
        });
        self.send(&value)
    }

    pub fn ready(&mut self) -> std::io::Result<()> {
        self.send(&serde_json::json!({"type":"ready"}))
    }
    pub fn start(&mut self) -> std::io::Result<()> {
        self.send(&serde_json::json!({"type":"start"}))
    }
    pub fn leave(&mut self) -> std::io::Result<()> {
        self.send(&serde_json::json!({"type":"leave"}))
    }
    pub fn quit(&mut self) -> std::io::Result<()> {
        self.send(&serde_json::json!({"type":"quit"}))
    }

    pub fn next_event(&mut self) -> std::io::Result<Option<EngineEvent>> {
        match self.rx.recv() {
            Ok(Ok(event)) => Ok(Some(event)),
            Ok(Err(err)) => Err(err),
            Err(_) => Ok(None),
        }
    }

    /// Like `next_event`, but returns `EngineEvent::Timeout` after `timeout`.
    pub fn next_event_timeout(
        &mut self,
        timeout: Duration,
    ) -> std::io::Result<Option<EngineEvent>> {
        match self.rx.recv_timeout(timeout) {
            Ok(Ok(event)) => Ok(Some(event)),
            Ok(Err(err)) => Err(err),
            Err(RecvTimeoutError::Timeout) => Ok(Some(EngineEvent::Timeout)),
            Err(RecvTimeoutError::Disconnected) => Ok(None),
        }
    }

    /// Wait for the next state, returning `None` on EOF or timeout.
    pub fn next_state_timeout(&mut self, timeout: Duration) -> std::io::Result<Option<GameState>> {
        let deadline = Instant::now() + timeout;
        let mut first = true;
        loop {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() && !first {
                return Ok(None);
            }
            first = false;
            match self.next_event_timeout(remaining)? {
                Some(EngineEvent::State(state)) => return Ok(Some(state)),
                Some(EngineEvent::Timeout) | None => return Ok(None),
                Some(_) => continue,
            }
        }
    }

    /// Wait for a state or any other event, returning `None` on EOF/timeout.
    /// Unlike `next_state`, this does not silently discard Error/Ws/Room events.
    pub fn next_state_or_event_timeout(
        &mut self,
        timeout: Duration,
    ) -> std::io::Result<Option<NextState>> {
        match self.next_event_timeout(timeout)? {
            Some(EngineEvent::State(state)) => Ok(Some(NextState::State(state))),
            Some(EngineEvent::Timeout) | None => Ok(None),
            Some(event) => Ok(Some(NextState::Event(event))),
        }
    }

    /// Block until the next `state` event, returning the game state.
    pub fn next_state(&mut self) -> std::io::Result<Option<GameState>> {
        loop {
            match self.next_event()? {
                Some(EngineEvent::State(state)) => return Ok(Some(state)),
                Some(_) => continue,
                None => return Ok(None),
            }
        }
    }

    /// Wait for the engine process to exit and return its status code.
    pub fn wait_code(&mut self) -> Option<i32> {
        // Closing stdin makes the engine exit (`--exit-on-stdin-close`) even
        // if the caller never asked it to quit. Bound the wait so a wedged
        // engine cannot block the caller forever.
        self.stdin.take();
        self.wait_code_timeout(Duration::from_secs(5))
    }

    /// Wait briefly for the engine to exit; kill it if it does not.
    pub fn wait_code_timeout(&mut self, timeout: Duration) -> Option<i32> {
        let deadline = Instant::now() + timeout;
        loop {
            match self.child.try_wait() {
                Ok(Some(status)) => return status.code(),
                Ok(None) => {
                    if Instant::now() >= deadline {
                        self.kill();
                        return None;
                    }
                    thread::sleep(Duration::from_millis(25));
                }
                Err(_) => return None,
            }
        }
    }

    /// Close stdin (the engine runs with `--exit-on-stdin-close`), wait up to
    /// `grace`, then kill it.
    pub fn shutdown(&mut self, grace: Duration) {
        // The engine is spawned with --exit-on-stdin-close, so dropping the
        // pipe is a non-blocking graceful shutdown even if its input pipe is full.
        self.stdin.take();
        let deadline = Instant::now() + grace;
        loop {
            match self.child.try_wait() {
                Ok(Some(_)) => return,
                Ok(None) => {
                    if Instant::now() >= deadline {
                        break;
                    }
                    thread::sleep(Duration::from_millis(25));
                }
                Err(_) => break,
            }
        }
        self.kill();
    }

    pub fn kill(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Drop for Engine {
    fn drop(&mut self) {
        self.shutdown(Duration::from_millis(750));
    }
}

/// Find `engine/headless.cjs` relative to the current directory or the repo root.
pub fn default_engine_path() -> PathBuf {
    if let Ok(p) = std::env::var("REBUILDSIM_ENGINE") {
        return PathBuf::from(p);
    }
    let candidates = [
        Path::new("engine/headless.cjs"),
        Path::new("../engine/headless.cjs"),
        Path::new("headless.cjs"),
    ];
    for c in candidates {
        if c.exists() {
            return c.to_path_buf();
        }
    }
    PathBuf::from("engine/headless.cjs")
}

pub fn find_me<'a>(state: &'a GameState, username: &str) -> Option<&'a Robot> {
    state.robots.iter().find(|r| r.name == username)
}

/// Decode the packed fuel frame: u16 count, u16 record size, u32 reserved,
/// then `count` records of `present u8, x u16, y u16, z u16` in 1/4096 m
/// fixed point (0x8000 = zero).
fn decode_fuel(payload: &[u8]) -> std::io::Result<Vec<Fuel>> {
    if payload.len() < 8 {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "fuel frame shorter than 8 bytes",
        ));
    }
    let count = u16::from_le_bytes([payload[0], payload[1]]) as usize;
    let rec = u16::from_le_bytes([payload[2], payload[3]]) as usize;
    if rec < 7 || payload.len() != 8 + count * rec {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            format!(
                "bad fuel frame: count={count} record={rec} len={}",
                payload.len()
            ),
        ));
    }
    let q = |o: usize| {
        let raw = u16::from_le_bytes([payload[o], payload[o + 1]]);
        (raw as f32 - 32768.0) / 4096.0
    };
    let mut out = Vec::with_capacity(count);
    for i in 0..count {
        let off = 8 + i * rec;
        out.push(Fuel {
            id: i as u16,
            present: payload[off] == 1,
            x: q(off + 1),
            y: q(off + 3),
            z: q(off + 5) + 0.045,
            vx: None,
            vy: None,
            vz: None,
            count: None,
            flags: None,
        });
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn frame(kind: u8, seq: u32, payload: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        out.extend_from_slice(b"RSB1");
        out.push(1);
        out.push(kind);
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&(payload.len() as u32).to_le_bytes());
        out.extend_from_slice(&seq.to_le_bytes());
        out.extend_from_slice(payload);
        out
    }

    #[test]
    fn rejects_flag_like_forwarded_values() {
        let mut opts = EngineOptions::new("engine.cjs", "Bot");
        opts.code = Some("ABCDE".into());
        opts.server = Some("--no-build-check".into());
        assert!(validate_options(&opts).is_err());
        opts.server = Some("localhost:8080".into());
        assert!(validate_options(&opts).is_ok());
        opts.username = "--binary".into();
        assert!(validate_options(&opts).is_err());
        opts.username = "Bot".into();
        opts.server = Some("host:".into());
        assert!(validate_options(&opts).is_err());
        opts.server = None;
        opts.hub_order = Some("Red".into());
        assert!(validate_options(&opts).is_err());
        opts.hub_order = Some("red".into());
        assert!(validate_options(&opts).is_ok());
        opts.server = Some("localhost:99999".into());
        assert!(validate_options(&opts).is_err());
        opts.server = Some(":8080".into());
        assert!(validate_options(&opts).is_err());
        opts.server = Some("[::1]:0".into());
        assert!(validate_options(&opts).is_err());
        opts.server = Some("[::1]:8080".into());
        assert!(validate_options(&opts).is_ok());
        opts.server = Some("[not-ipv6]:8080".into());
        assert!(validate_options(&opts).is_err());
        opts.server = Some("foo/bar:8080".into());
        assert!(validate_options(&opts).is_err());
    }

    #[test]
    fn missing_identity_fields_default_to_unknown() {
        let state: GameState =
            serde_json::from_str(r#"{"seq":1,"t":0,"phase":"auto","substage":"auto"}"#)
                .expect("partial state");
        assert_eq!(state.alliance, "unknown");
        assert_eq!(state.frame, "unknown");
        let robot: Robot =
            serde_json::from_str(r#"{"name":"x","x":0.0,"y":0.0,"z":0.0,"heading":0.0}"#)
                .expect("partial robot");
        assert_eq!(robot.alliance, "unknown");
    }

    #[test]
    fn error_keeps_extra_diagnostics() {
        let event: EngineEvent = serde_json::from_str(
            r#"{"type":"error","error":"build_drift","cached":"a","server":"b"}"#,
        )
        .expect("error event");
        match event {
            EngineEvent::Error { error, extra, .. } => {
                assert_eq!(error, "build_drift");
                assert_eq!(extra.get("server").and_then(|v| v.as_str()), Some("b"));
            }
            other => panic!("expected error, got {other:?}"),
        }
    }

    #[test]
    fn foul_event_and_counters_parse() {
        let event: EngineEvent = serde_json::from_str(
            r#"{"type":"foul","clock":91.059,"rule":"G418","severity":"major",
                "robot_index":0,"name":"potat9086","team_id":4414,"alliance":"red"}"#,
        )
        .expect("foul event");
        match event {
            EngineEvent::Foul {
                rule,
                severity,
                robot_index,
                name,
                team_id,
                ..
            } => {
                assert_eq!(rule, "G418");
                assert_eq!(severity, "major");
                assert_eq!(robot_index, 0);
                assert_eq!(name.as_deref(), Some("potat9086"));
                assert_eq!(team_id, Some(4414));
            }
            other => panic!("expected foul, got {other:?}"),
        }

        let state: GameState = serde_json::from_str(
            r#"{"seq":1,"t":0,"phase":"teleop","substage":"shift1",
                "fouls":{"red":{"minor":3,"major":8},
                         "blue":{"minor":0,"major":0},"count":11}}"#,
        )
        .expect("state with fouls");
        let fouls = state.fouls.expect("fouls block");
        assert_eq!(fouls.red.minor, 3);
        assert_eq!(fouls.red.major, 8);
        assert_eq!(fouls.blue.major, 0);
        assert_eq!(fouls.count, 11);
    }

    #[test]
    fn pin_state_parses() {
        let state: GameState = serde_json::from_str(
            r#"{"seq":1,"t":0,"phase":"teleop","substage":"shift1",
                "pin":{"active":true,"seconds":2.1,"next_interval_in":0.9,
                       "intervals":0,"distance":1.12,"robot":"DummyBot",
                       "team_id":359,"alliance":"blue"}}"#,
        )
        .expect("state with pin");
        let pin = state.pin.expect("pin block");
        assert!(pin.active);
        assert!((pin.seconds - 2.1).abs() < 1e-4);
        assert!((pin.next_interval_in - 0.9).abs() < 1e-4);
        assert_eq!(pin.robot.as_deref(), Some("DummyBot"));
        assert_eq!(pin.team_id, Some(359));
        assert_eq!(pin.alliance.as_deref(), Some("blue"));
    }

    #[test]
    fn chat_event_parses_system_and_player_messages() {
        let player: EngineEvent = serde_json::from_str(
            r#"{"type":"chat","name":"ChatProbe","text":"hello","system":false,"kind":0}"#,
        )
        .expect("player chat");
        match player {
            EngineEvent::Chat { name, text, system, kind } => {
                assert_eq!(name, "ChatProbe");
                assert_eq!(text, "hello");
                assert!(!system);
                assert_eq!(kind, 0);
            }
            other => panic!("expected chat, got {other:?}"),
        }
        let system: EngineEvent = serde_json::from_str(
            r#"{"type":"chat","name":"","text":"Bot arrived","system":true,"kind":3}"#,
        )
        .expect("system chat");
        match system {
            EngineEvent::Chat { system, kind, .. } => {
                assert!(system);
                assert_eq!(kind, 3);
            }
            other => panic!("expected chat, got {other:?}"),
        }
    }

    #[test]
    fn room_match_active_is_optional() {
        let active: EngineEvent = serde_json::from_str(
            r#"{"type":"room","code":"ABCDE","host":false,"seated":true,"match_active":true}"#,
        )
        .expect("room with match_active");
        match active {
            EngineEvent::Room { match_active, .. } => assert_eq!(match_active, Some(true)),
            other => panic!("expected room, got {other:?}"),
        }
        let legacy: EngineEvent =
            serde_json::from_str(r#"{"type":"room","code":"ABCDE","host":false,"seated":true}"#)
                .expect("legacy room");
        match legacy {
            EngineEvent::Room { match_active, .. } => assert_eq!(match_active, None),
            other => panic!("expected room, got {other:?}"),
        }
    }

    #[test]
    fn null_alliance_is_unknown() {
        let state: GameState =
            serde_json::from_str(r#"{"seq":1,"t":0.0,"phase":"auto","alliance":null}"#)
                .expect("state with null alliance should parse");
        assert_eq!(state.alliance, "unknown");
    }

    #[test]
    fn fuel_optional_json_fields() {
        let fuel: Fuel = serde_json::from_str(
            r#"{"id":1,"x":0.0,"y":0.0,"z":0.0,"present":true,"count":2,"flags":7}"#,
        )
        .expect("fuel with optional fields");
        assert_eq!(fuel.count, Some(2));
        assert_eq!(fuel.flags, Some(7));
    }

    #[test]
    fn fuel_roundtrip() {
        let mut payload = Vec::new();
        payload.extend_from_slice(&2u16.to_le_bytes());
        payload.extend_from_slice(&7u16.to_le_bytes());
        payload.extend_from_slice(&0u32.to_le_bytes());
        for (x, y, z) in [
            (32768u16, 32768u16, 32768u16),
            (32768 + 4096, 32768 - 4096, 32768),
        ] {
            payload.push(1);
            payload.extend_from_slice(&x.to_le_bytes());
            payload.extend_from_slice(&y.to_le_bytes());
            payload.extend_from_slice(&z.to_le_bytes());
        }
        let fuel = decode_fuel(&payload).expect("valid fuel payload");
        assert_eq!(fuel.len(), 2);
        assert_eq!(fuel[0].id, 0);
        assert!((fuel[1].x - 1.0).abs() < 1e-6);
        assert!((fuel[1].y + 1.0).abs() < 1e-6);
        assert!((fuel[0].z - 0.045).abs() < 1e-6);
    }

    #[test]
    fn frame_header_is_validated() {
        let mut bad = frame(1, 0, b"{}");
        bad[4] = 99;
        let mut reader = BufReader::new(Cursor::new(bad));
        assert!(read_frame(&mut reader).is_err());

        let huge = frame(1, 0, &[]);
        let mut huge = huge;
        huge[8..12].copy_from_slice(&(32u32 * 1024 * 1024).to_le_bytes());
        let mut reader = BufReader::new(Cursor::new(huge));
        assert!(read_frame(&mut reader).is_err());

        let mut reader = BufReader::new(Cursor::new(b"RSB1".to_vec()));
        assert!(read_frame(&mut reader).is_err());
    }

    #[test]
    fn binary_state_attaches_fuel() {
        let mut fuel_payload = Vec::new();
        fuel_payload.extend_from_slice(&1u16.to_le_bytes());
        fuel_payload.extend_from_slice(&7u16.to_le_bytes());
        fuel_payload.extend_from_slice(&0u32.to_le_bytes());
        fuel_payload.push(1);
        fuel_payload.extend_from_slice(&32768u16.to_le_bytes());
        fuel_payload.extend_from_slice(&32768u16.to_le_bytes());
        fuel_payload.extend_from_slice(&32768u16.to_le_bytes());

        let state = br#"{"type":"state","seq":7,"t":0,"phase":"auto","fuel_bin":true,"fuel_ok":true,"fuel_count":1}"#;
        let mut stream = Vec::new();
        stream.extend(frame(2, 7, &fuel_payload));
        stream.extend(frame(1, 7, state));
        let mut reader = BufReader::new(Cursor::new(stream));
        let mut pending = Vec::new();
        let mut seq = None;
        let event = read_next_event(&mut reader, true, &mut pending, &mut seq)
            .expect("state frame")
            .expect("event");
        match event {
            EngineEvent::State(s) => {
                assert_eq!(s.fuel.len(), 1);
                assert!(s.fuel_ok);
            }
            other => panic!("expected state, got {other:?}"),
        }
    }
}
