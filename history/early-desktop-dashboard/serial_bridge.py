from __future__ import annotations

import argparse
from collections import deque
import json
import math
import re
import sys
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import quote


ROOT = Path(__file__).resolve().parent
RUNTIME_DIR = ROOT / "runtime"
DEFAULT_LIVE_FILE = RUNTIME_DIR / "live.json"
DEFAULT_APP_FILE = RUNTIME_DIR / "app.json"
DEFAULT_HISTORY_FILE = RUNTIME_DIR / "history-import.json"
DEFAULT_CRANK_RADIUS_M = 0.1725

MONITOR_RE = re.compile(
    r"^\s*(?P<force>-?\d+(?:\.\d+)?)N,\s*"
    r"(?P<mps>-?\d+(?:\.\d+)?)m/s,\s*"
    r"(?P<power>-?\d+)W,\s*"
    r"(?P<ztilt>-?\d+(?:\.\d+)?)\/(?P<zroll>-?\d+(?:\.\d+)?)\s*,\s*"
    r"(?P<revs>\d+),\s*(?P<load>\d+)\/(?P<zrot>\d+)\s*$"
)
STOP_RE = re.compile(
    r"^\s*(?P<force>-?\d+(?:\.\d+)?)N \* "
    r"(?P<mps>-?\d+(?:\.\d+)?)m/s = "
    r"(?P<power>-?\d+)W "
    r"\(Z=(?P<ztilt>-?\d+(?:\.\d+)?)\/(?P<zroll>-?\d+(?:\.\d+)?)\, STOP\)\s*$"
)
SESSION_ROW_RE = re.compile(
    r"^\s*(?P<revs>\d+)\s*,\s*(?P<rotation_ms>\d+)\s*,\s*(?P<power>-?\d+)\s*,\s*(?P<cadence>-?\d+)\s*,\s*(?P<force>-?\d+)\s*$"
)
BATTERY_RE = re.compile(
    r"(?:(?:Battery level|Battery|电量|电池电量)\s*[:：]\s*(?P<pct>\d+(?:\.\d+)?)%\s*\((?P<voltage>\d+(?:\.\d+)?)V\))"
)
TEMP_RE = re.compile(
    r"(?:(?:Temperature|温度)\s*[:：]\s*(?P<temp>-?\d+(?:\.\d+)?)\s*(?:Celsius|°C|℃)?)",
    re.IGNORECASE,
)
OFFSET_RE = re.compile(r"(?:(?:Load offset(?: cal)?|零点偏移|载荷偏移)\s*[:：]\s*(?P<offset>-?\d+))", re.IGNORECASE)
MULTIPLIER_RE = re.compile(
    r"(?:(?:Load multiplier(?: cal)?|载荷系数|标定系数)\s*[:：]\s*(?P<mult>-?\d+(?:\.\d+)?))",
    re.IGNORECASE,
)
FAKE_RE = re.compile(r"^Fake:\s*Force=(?P<power>-?\d+)\s+Crank revs=(?P<revs>\d+)")
FIRMWARE_RE = re.compile(
    r"^(?:Firmware|FW|固件)(?: version| 版本)?\s*[:=：]\s*(?P<firmware>\S.+?)\s*$",
    re.IGNORECASE,
)
SERIAL_RE = re.compile(
    r"^(?:Serial|Serial number|Device serial|设备序列号|序列号)\s*[:=：]\s*(?P<serial>[A-Za-z0-9._-]+)\s*$",
    re.IGNORECASE,
)
DEVICE_NAME_RE = re.compile(
    r"^(?:Device name|Meter name|Product|设备名称|功率计名称|产品名称)\s*[:=：]\s*(?P<name>\S.+?)\s*$",
    re.IGNORECASE,
)
TX_POWER_RE = re.compile(
    r"^(?:TX power|Tx power|Radio power|发射功率|无线功率)\s*[:=：]\s*(?P<dbm>-?\d+(?:\.\d+)?)\s*dBm\s*$",
    re.IGNORECASE,
)
RUNTIME_HOURS_RE = re.compile(
    r"^(?:Runtime(?: hours)?(?: est)?|Uptime|运行时长|运行时间)\s*[:=：]\s*(?P<hours>-?\d+(?:\.\d+)?)\s*h(?:ours?|小时)?\s*$",
    re.IGNORECASE,
)
LOG_PREFIX_RE = re.compile(
    r"^\s*(?:"
    r"\[[^\]]+\]\s*|"
    r"\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:[.,]\d+)?(?:Z|[+-]\d{2}:\d{2})?\s*|"
    r"\d{2}:\d{2}:\d{2}(?:[.,]\d+)?\s*|"
    r"(?:DEBUG|INFO|WARN|WARNING|ERROR|TRACE)\s*[:|-]\s*"
    r")+",
    re.IGNORECASE,
)
SESSION_MARKER_RE = re.compile(
    r"^(?:(?:Session|Ride|Workout|History session)(?: start| begin| id| label)?|"
    r"(?:会话|骑行|训练)(?:开始|编号|标签)?)\s*[:=：#-]\s*(?P<label>\S.+?)\s*$",
    re.IGNORECASE,
)
SESSION_END_RE = re.compile(
    r"^(?:Session|Ride|Workout|History session)(?: end| stop| finish| complete| done)\s*[:= -]?\s*(?P<label>\S.*)?$",
    re.IGNORECASE,
)
SESSION_NUMBERED_MARKER_RE = re.compile(
    r"^(?:Session|Ride|Workout|History session)\s*(?:start|begin)?\s*(?:#|id\s*[:= -]?)\s*(?P<key>[A-Za-z0-9._-]+)"
    r"(?:\s*(?:-|:|label\s*[:=])\s*(?P<label>\S.*))?\s*$",
    re.IGNORECASE,
)
SESSION_NUMBERED_END_RE = re.compile(
    r"^(?:Session|Ride|Workout|History session)\s*(?:end|stop|finish|complete|done)\s*(?:#|id\s*[:= -]?)?\s*(?P<key>[A-Za-z0-9._-]+)?"
    r"(?:\s*(?:-|:)\s*(?P<label>\S.*))?\s*$",
    re.IGNORECASE,
)
KV_SEGMENT_RE = re.compile(r"^\s*(?P<key>[A-Za-z][A-Za-z0-9 _./-]{0,40}?)\s*[:=]\s*(?P<value>.+?)\s*$")
KV_NEXT_KEY_RE = re.compile(r"^\s*[A-Za-z][A-Za-z0-9 _./-]{0,40}?\s*[:=]")
INVALID_SESSION_MARKERS = {"-", "n/a", "na", "none", "null", "nil", "unknown"}

KV_ALIASES = {
    "firmware": "firmware",
    "fw": "firmware",
    "serial": "serial",
    "serial number": "serial",
    "device serial": "serial",
    "device name": "device_name",
    "meter name": "device_name",
    "product": "device_name",
    "tx power": "tx_power_dbm",
    "radio power": "tx_power_dbm",
    "runtime": "runtime_hours_est",
    "runtime hours": "runtime_hours_est",
    "runtime hours est": "runtime_hours_est",
    "uptime": "runtime_hours_est",
    "battery": "battery_pct",
    "battery level": "battery_pct",
    "voltage": "battery_voltage_v",
    "battery voltage": "battery_voltage_v",
    "temperature": "temperature_c",
    "temp": "temperature_c",
    "load offset": "zero_offset_counts",
    "load offset cal": "zero_offset_counts",
    "zero offset": "zero_offset_counts",
    "load multiplier": "load_multiplier",
    "load multiplier cal": "load_multiplier",
    "session": "session_label",
    "session start": "session_label",
    "session label": "session_label",
    "session key": "session_key",
    "session id": "session_key",
    "ride": "session_label",
    "ride label": "session_label",
    "ride id": "session_key",
    "workout": "session_label",
    "workout label": "session_label",
    "workout id": "session_key",
    "history session": "session_label",
    "history session label": "session_label",
    "history session key": "session_key",
    "history session id": "session_key",
    "power": "power_w",
    "cadence": "cadence_rpm",
    "torque": "torque_nm",
    "speed": "speed_kph",
    "speed kph": "speed_kph",
    "crank revs": "crank_revs",
    "revs": "crank_revs",
    "rotation ms": "rotation_ms",
    "rotation_ms": "rotation_ms",
    "force": "force_n",
    "force n": "force_n",
    "packet_age": "packet_age_ms",
    "packet age": "packet_age_ms",
    "packet age ms": "packet_age_ms",
    "signal quality": "signal_quality",
}

BATTERY_RE = re.compile(
    r"(?i)\b(?:battery level|battery|batt(?:ery)?)\b[^0-9-]*(?P<pct>\d+(?:\.\d+)?)%(?:\s*\((?P<voltage>\d+(?:\.\d+)?)V\))?"
)
TEMP_RE = re.compile(
    r"(?i)\b(?:temperature|temp(?:erature)?)\b[^0-9-]*(?P<temp>-?\d+(?:\.\d+)?)\s*(?:Celsius|°C|℃)?"
)
ELAPSED_RE = re.compile(
    r"^(?:Elapsed(?: time)?|Duration|Uptime|Timer)\s*[:=]\s*(?P<elapsed>\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d{1,3})?)\s*$",
    re.IGNORECASE,
)
SESSION_MARKER_RE = re.compile(
    r"^(?:(?:Session|Ride|Workout|History session|Lap|Block|Interval|Set)(?: start| begin| id| label)?|"
    r"(?:浼氳瘽|楠戣|璁粌)(?:寮€濮媩缂栧彿|鏍囩)?)\s*[:=锛?-]\s*(?P<label>\S.+?)\s*$",
    re.IGNORECASE,
)
SESSION_END_RE = re.compile(
    r"^(?:Session|Ride|Workout|History session|Lap|Block|Interval|Set)(?: end| stop| finish| complete| done)\s*[:= -]?\s*(?P<label>\S.*)?$",
    re.IGNORECASE,
)
SESSION_NUMBERED_MARKER_RE = re.compile(
    r"^(?:Session|Ride|Workout|History session|Lap|Block|Interval|Set)\s*(?:start|begin)?\s*(?:#|id\s*[:= -]?)\s*(?P<key>[A-Za-z0-9._-]+)"
    r"(?:\s*(?:-|:|label\s*[:=])\s*(?P<label>\S.*))?\s*$",
    re.IGNORECASE,
)
SESSION_NUMBERED_END_RE = re.compile(
    r"^(?:Session|Ride|Workout|History session|Lap|Block|Interval|Set)\s*(?:end|stop|finish|complete|done)\s*(?:#|id\s*[:= -]?)?\s*(?P<key>[A-Za-z0-9._-]+)?"
    r"(?:\s*(?:-|:)\s*(?P<label>\S.*))?\s*$",
    re.IGNORECASE,
)
SESSION_BARE_NUMBERED_MARKER_RE = re.compile(
    r"^(?:Session|Ride|Workout|History session|Lap|Block|Interval|Set)\s+(?P<key>\d+)"
    r"(?:\s*(?:start|begin))?(?:\s*(?:-|:))?\s*(?P<label>\S.*)?$",
    re.IGNORECASE,
)
SESSION_BARE_NUMBERED_END_RE = re.compile(
    r"^(?:Session|Ride|Workout|History session|Lap|Block|Interval|Set)\s+(?P<key>\d+)"
    r"\s*(?:end|stop|finish|complete|done)(?:\s*(?:-|:)\s*(?P<label>\S.*))?\s*$",
    re.IGNORECASE,
)
SESSION_TRAILING_NUMBERED_MARKER_RE = re.compile(
    r"^(?:Session|Ride|Workout|History session|Lap|Block|Interval|Set)\s*#(?P<key>[A-Za-z0-9._-]+)"
    r"(?:\s*(?:start|begin))?(?:\s*(?:-|:))?\s*(?P<label>\S.*)?$",
    re.IGNORECASE,
)
SESSION_TRAILING_NUMBERED_END_RE = re.compile(
    r"^(?:Session|Ride|Workout|History session|Lap|Block|Interval|Set)\s*#(?P<key>[A-Za-z0-9._-]+)"
    r"\s*(?:end|stop|finish|complete|done)(?:\s*(?:-|:)\s*(?P<label>\S.*))?\s*$",
    re.IGNORECASE,
)
KV_ALIASES.update(
    {
        "batt": "battery_pct",
        "battery pct": "battery_pct",
        "battery %": "battery_pct",
        "temp c": "temperature_c",
        "timestamp": "sample_timestamp",
        "datetime": "sample_timestamp",
        "time": "sample_timestamp",
        "logged at": "sample_timestamp",
        "recorded at": "sample_timestamp",
        "recorded_at": "sample_timestamp",
        "sample timestamp": "sample_timestamp",
        "sample timestamp ms": "sample_timestamp",
        "sample timestamp s": "sample_timestamp",
        "sample time": "sample_timestamp",
        "sample time ms": "sample_timestamp",
        "sample time s": "sample_timestamp",
        "event time": "sample_timestamp",
        "event time ms": "sample_timestamp",
        "event time s": "sample_timestamp",
        "timestamp ms": "sample_timestamp",
        "timestamp s": "sample_timestamp",
        "datetime ms": "sample_timestamp",
        "datetime s": "sample_timestamp",
        "time ms": "sample_timestamp",
        "time s": "sample_timestamp",
        "logged at ms": "sample_timestamp",
        "logged at s": "sample_timestamp",
        "recorded at ms": "sample_timestamp",
        "recorded at s": "sample_timestamp",
        "recorded_at_ms": "sample_timestamp",
        "recorded_at_s": "sample_timestamp",
        "logged_at_ms": "sample_timestamp",
        "logged_at_s": "sample_timestamp",
        "event_time_ms": "sample_timestamp",
        "event_time_s": "sample_timestamp",
        "sample_timestamp_ms": "sample_timestamp",
        "sample_timestamp_s": "sample_timestamp",
        "lap": "session_label",
        "lap label": "session_label",
        "lap key": "session_key",
        "lap id": "session_key",
        "block": "session_label",
        "block label": "session_label",
        "block key": "session_key",
        "block id": "session_key",
        "interval": "session_label",
        "interval label": "session_label",
        "interval key": "session_key",
        "interval id": "session_key",
        "set": "session_label",
        "set label": "session_label",
        "set key": "session_key",
        "set id": "session_key",
        "session end": "session_end",
        "session stop": "session_end",
        "session done": "session_end",
        "session complete": "session_end",
        "session completed": "session_end",
        "ride end": "session_end",
        "ride stop": "session_end",
        "ride done": "session_end",
        "ride complete": "session_end",
        "ride completed": "session_end",
        "workout end": "session_end",
        "workout stop": "session_end",
        "workout done": "session_end",
        "workout complete": "session_end",
        "workout completed": "session_end",
        "history session end": "session_end",
        "history session stop": "session_end",
        "history session done": "session_end",
        "history session complete": "session_end",
        "history session completed": "session_end",
        "lap end": "session_end",
        "lap stop": "session_end",
        "lap done": "session_end",
        "lap complete": "session_end",
        "lap completed": "session_end",
        "block end": "session_end",
        "block stop": "session_end",
        "block done": "session_end",
        "block complete": "session_end",
        "block completed": "session_end",
        "interval end": "session_end",
        "interval stop": "session_end",
        "interval done": "session_end",
        "interval complete": "session_end",
        "interval completed": "session_end",
        "set end": "session_end",
        "set stop": "session_end",
        "set done": "session_end",
        "set complete": "session_end",
        "set completed": "session_end",
        "elapsed": "elapsed_time",
        "elapsed time": "elapsed_time",
        "elapsed ms": "elapsed_time",
        "elapsed s": "elapsed_seconds",
        "elapsed sec": "elapsed_seconds",
        "elapsed secs": "elapsed_seconds",
        "elapsed second": "elapsed_seconds",
        "elapsed seconds": "elapsed_seconds",
        "elapsed milliseconds": "elapsed_time",
        "duration": "elapsed_time",
        "duration ms": "elapsed_time",
        "duration s": "elapsed_seconds",
        "duration sec": "elapsed_seconds",
        "duration secs": "elapsed_seconds",
        "duration second": "elapsed_seconds",
        "duration seconds": "elapsed_seconds",
        "duration milliseconds": "elapsed_time",
        "timer": "elapsed_time",
        "timer ms": "elapsed_time",
        "timer s": "elapsed_seconds",
        "timer sec": "elapsed_seconds",
        "timer secs": "elapsed_seconds",
        "timer second": "elapsed_seconds",
        "timer seconds": "elapsed_seconds",
        "uptime ms": "elapsed_time",
        "uptime s": "elapsed_seconds",
        "uptime sec": "elapsed_seconds",
        "uptime secs": "elapsed_seconds",
        "uptime second": "elapsed_seconds",
        "uptime seconds": "elapsed_seconds",
    }
)


def iso_now() -> str:
    return datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")


def iso_at(dt: datetime, *, timespec: str = "seconds") -> str:
    return dt.astimezone().isoformat(timespec=timespec)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Bridge newline-delimited power meter JSON into the commercial dashboard."
    )
    parser.add_argument("--stdin", action="store_true", help="Read JSON lines from stdin instead of serial.")
    parser.add_argument("--port", help="Serial port, for example COM3.")
    parser.add_argument("--baud", type=int, default=115200, help="Serial baud rate.")
    parser.add_argument(
        "--target",
        choices=["live-file", "app-file", "live-http", "app-http", "history-file", "history-http"],
        default="live-file",
        help="Where normalized payloads should be written.",
    )
    parser.add_argument(
        "--url",
        default="http://127.0.0.1:8787/api/ingest/live",
        help="HTTP ingest endpoint when using live-http or app-http.",
    )
    parser.add_argument(
        "--device-name",
        default="Cycle Power Meter",
        help="Fallback device name when the incoming payload does not provide one.",
    )
    parser.add_argument(
        "--firmware",
        default="bridge-live",
        help="Fallback firmware label when the incoming payload does not provide one.",
    )
    parser.add_argument(
        "--input-format",
        choices=["auto", "json", "firmware-text"],
        default="auto",
        help="Expected input format for incoming lines.",
    )
    parser.add_argument(
        "--crank-radius-m",
        type=float,
        default=DEFAULT_CRANK_RADIUS_M,
        help="Crank radius used when deriving cadence from firmware monitor text.",
    )
    parser.add_argument(
        "--serial-id",
        default="unknown",
        help="Fallback device serial identifier.",
    )
    parser.add_argument(
        "--history-start",
        help="Session start timestamp for firmware history import, for example 2026-03-26T09:00:00+08:00.",
    )
    parser.add_argument(
        "--history-source-mode",
        default="firmware_csv",
        help="source.mode to use when emitting history snapshots from firmware text session rows.",
    )
    return parser.parse_args()


class BridgeState:
    def __init__(self) -> None:
        self.recent_power = deque(maxlen=60)
        self.recent_cadence = deque(maxlen=60)
        self.last_battery_pct: float | None = None
        self.last_battery_voltage_v: float | None = None
        self.last_temperature_c: float | None = None
        self.last_zero_offset_counts: int | None = None
        self.last_load_multiplier: float | None = None
        self.last_crank_revs: int = 0
        self.last_device_name: str | None = None
        self.last_firmware: str | None = None
        self.last_serial_id: str | None = None
        self.last_tx_power_dbm: float | None = None
        self.last_runtime_hours_est: float | None = None
        self.history_session_index: int = 0
        self.history_session_label: str | None = None
        self.history_session_key: str | None = None
        self.history_session_explicit: bool = False
        self.history_session_source: str | None = None
        self.next_history_session_source: str | None = None
        self.pending_history_elapsed_ms: int | None = None
        self.last_history_elapsed_ms: int | None = None
        self.last_live_sample_at: datetime | None = None

    def remember(self, power_w: float | None, cadence_rpm: float | None) -> None:
        if power_w is not None:
            self.recent_power.append(float(power_w))
        if cadence_rpm is not None:
            self.recent_cadence.append(float(cadence_rpm))

    def avg_power(self, window: int) -> float:
        values = list(self.recent_power)[-window:]
        return sum(values) / len(values) if values else 0.0

    def device_name(self, args: argparse.Namespace) -> str:
        return self.last_device_name or args.device_name

    def firmware(self, args: argparse.Namespace) -> str:
        return self.last_firmware or args.firmware

    def serial_id(self, args: argparse.Namespace) -> str | None:
        return normalize_serial_identifier(self.last_serial_id or args.serial_id)

    def tx_power_dbm(self) -> float:
        return self.last_tx_power_dbm if self.last_tx_power_dbm is not None else -8.0

    def runtime_hours_est(self) -> float:
        return self.last_runtime_hours_est if self.last_runtime_hours_est is not None else 0.0

    def open_history_session(self, label: str | None = None, key: str | None = None, source: str | None = None) -> None:
        self.history_session_index += 1
        clean_label = normalize_session_marker_label(label)
        clean_key = normalize_session_marker_key(key)
        self.history_session_label = clean_label or None
        self.history_session_explicit = bool(clean_label or clean_key)
        default_source = "firmware_marker" if self.history_session_explicit else (source or self.next_history_session_source or "bridge_sequence")
        self.history_session_source = default_source
        self.next_history_session_source = None
        if clean_key:
            self.history_session_key = clean_key
            return
        base = clean_label or f"session-{self.history_session_index:03d}"
        slug = re.sub(r"[^A-Za-z0-9._-]+", "-", base).strip("-").lower() or f"session-{self.history_session_index:03d}"
        self.history_session_key = f"history-{self.history_session_index:03d}-{slug}"

    def sync_history_session(self, label: str | None = None, key: str | None = None) -> None:
        clean_label = normalize_session_marker_label(label)
        clean_key = normalize_session_marker_key(key)
        current_label = self.history_session_label
        current_key = self.history_session_key
        if clean_key:
            if current_key == clean_key and (clean_label is None or current_label == clean_label):
                return
            self.open_history_session(clean_label, clean_key)
            return
        if clean_label:
            if current_label == clean_label:
                return
            self.open_history_session(clean_label)

    def ensure_history_session(self) -> tuple[str, str | None]:
        if self.history_session_key is None:
            self.open_history_session()
        return self.history_session_key or "history-001-session-001", self.history_session_label

    def close_history_session(self, label: str | None = None, key: str | None = None) -> bool:
        if self.history_session_key is None and self.history_session_label is None:
            return False
        clean_label = normalize_session_marker_label(label)
        clean_key = normalize_session_marker_key(key)
        if clean_key and self.history_session_key and clean_key.lower() != self.history_session_key.lower():
            return False
        if clean_label and self.history_session_label and clean_label.lower() != self.history_session_label.lower():
            return False
        self.history_session_label = None
        self.history_session_key = None
        self.history_session_explicit = False
        self.history_session_source = None
        return True

    def sync_history_elapsed(self, elapsed_ms: int | None) -> bool:
        self.pending_history_elapsed_ms = elapsed_ms
        if elapsed_ms is None:
            return False
        previous = self.last_history_elapsed_ms
        self.last_history_elapsed_ms = elapsed_ms
        if previous is None:
            return False
        if elapsed_ms + 1000 < previous:
            self.history_session_label = None
            self.history_session_key = None
            self.history_session_explicit = False
            self.history_session_source = None
            self.next_history_session_source = "elapsed_reset"
            return True
        return False

    def current_session_payload(self) -> dict[str, str | None]:
        if self.history_session_key is None and self.history_session_label is None:
            return {"key": None, "label": None, "source": None}
        return {
            "key": self.history_session_key,
            "label": self.history_session_label,
            "source": self.history_session_source or ("firmware_marker" if self.history_session_explicit else "bridge_sequence"),
        }


def first_present(*values: object) -> object | None:
    for value in values:
        if value is not None:
            return value
    return None


def normalize_key(key: str) -> str:
    normalized = re.sub(r"\s+", " ", key.strip().lower())
    if normalized in KV_ALIASES.values():
        return normalized
    if normalized in KV_ALIASES:
        return KV_ALIASES[normalized]
    normalized_variant = re.sub(r"\s+", " ", normalized.replace("_", " ").replace("-", " ")).strip()
    if normalized_variant in KV_ALIASES.values():
        return normalized_variant
    return KV_ALIASES.get(normalized_variant, normalized_variant)


def extract_number(value: object) -> float | None:
    if isinstance(value, (int, float)):
        return float(value)
    if not isinstance(value, str):
        return None
    match = re.search(r"-?\d+(?:\.\d+)?", value)
    return float(match.group(0)) if match else None


def parse_elapsed_ms(value: object) -> int | None:
    if isinstance(value, (int, float)):
        return max(int(value), 0)
    if not isinstance(value, str):
        return None
    text = value.strip()
    if not text:
        return None
    if re.fullmatch(r"-?\d+(?:\.\d+)?(?:\s*ms)?", text, re.IGNORECASE):
        number = extract_number(text)
        if number is None:
            return None
        return max(int(number), 0)
    if re.fullmatch(r"-?\d+(?:\.\d+)?(?:\s*(?:s|sec|secs|second|seconds))", text, re.IGNORECASE):
        number = extract_number(text)
        if number is None:
            return None
        return max(int(round(number * 1000.0)), 0)
    match = re.fullmatch(r"(?P<head>\d{1,2}:\d{2})(?::(?P<seconds>\d{2}))?(?:[.,](?P<fraction>\d{1,3}))?", text)
    if not match:
        return None
    head = match.group("head")
    seconds_text = match.group("seconds")
    if seconds_text is None:
        hours = 0
        minutes_text, seconds_text = head.split(":", 1)
    else:
        hours_text, minutes_text = head.split(":", 1)
        hours = int(hours_text)
    minutes = int(minutes_text)
    seconds = int(seconds_text)
    fraction = (match.group("fraction") or "").ljust(3, "0")
    millis = int(fraction) if fraction else 0
    return ((hours * 60 + minutes) * 60 + seconds) * 1000 + millis


def parse_elapsed_seconds(value: object) -> int | None:
    if isinstance(value, (int, float)):
        return max(int(round(float(value) * 1000.0)), 0)
    if not isinstance(value, str):
        return None
    text = value.strip()
    if not text:
        return None
    if re.fullmatch(r"-?\d+(?:\.\d+)?(?:\s*(?:s|sec|secs|second|seconds))?", text, re.IGNORECASE):
        number = extract_number(text)
        if number is None:
            return None
        return max(int(round(number * 1000.0)), 0)
    return None


def extract_elapsed_value_ms(values: dict[str, str]) -> int | None:
    if (elapsed_seconds := values.get("elapsed_seconds")) is not None:
        parsed_seconds = parse_elapsed_seconds(elapsed_seconds)
        if parsed_seconds is not None:
            return parsed_seconds
    return parse_elapsed_ms(values.get("elapsed_time"))


def parse_key_value_pairs(line: str) -> dict[str, str]:
    def flush_segment(segment: str, target: dict[str, str]) -> None:
        match = KV_SEGMENT_RE.match(segment.strip())
        if not match:
            return
        key = normalize_key(match.group("key"))
        value = match.group("value").strip()
        if key and value:
            target[key] = value

    pairs: dict[str, str] = {}
    segment: list[str] = []
    length = len(line)
    for index, char in enumerate(line):
        if char == ";":
            flush_segment("".join(segment), pairs)
            segment = []
            continue
        if char == ",":
            remainder = line[index + 1 :]
            if KV_NEXT_KEY_RE.match(remainder):
                flush_segment("".join(segment), pairs)
                segment = []
                continue
        segment.append(char)
    flush_segment("".join(segment), pairs)
    return pairs


def normalize_session_marker_key(value: str | None) -> str | None:
    if not value:
        return None
    cleaned = value.strip()
    if not cleaned:
        return None
    if cleaned.casefold() in INVALID_SESSION_MARKERS:
        return None
    if re.fullmatch(r"\d+", cleaned):
        return f"session-{cleaned}"
    return cleaned


def normalize_session_marker_label(value: str | None) -> str | None:
    if not value:
        return None
    cleaned = value.strip()
    if not cleaned:
        return None
    if cleaned.casefold() in INVALID_SESSION_MARKERS:
        return None
    return cleaned


def normalize_serial_identifier(value: object) -> str | None:
    if value is None:
        return None
    cleaned = str(value).strip()
    if not cleaned:
        return None
    if cleaned.casefold() in INVALID_SESSION_MARKERS:
        return None
    return cleaned


def normalize_session_payload(session: object, payload: dict) -> dict[str, str | None]:
    session_map = session if isinstance(session, dict) else {}
    key = normalize_session_marker_key(first_present(session_map.get("key"), payload.get("session_key")))
    label = normalize_session_marker_label(first_present(session_map.get("label"), payload.get("session_label")))
    source = first_present(session_map.get("source"), payload.get("session_source"))
    source_text = str(source).strip() if source is not None else None
    return {
        "key": key,
        "label": label,
        "source": source_text or None,
    }


def is_truthy_text(value: object) -> bool:
    if isinstance(value, bool):
        return value
    if value is None:
        return False
    text = str(value).strip().lower()
    return text in {"1", "true", "yes", "y", "on", "done", "complete", "completed", "ended", "finished", "stop", "stopped"}


def is_firmware_csv_header(line: str) -> bool:
    stripped = line.strip()
    if not stripped or ":" in stripped or "=" in stripped:
        return False
    parts = [part.strip().lower().lstrip("#") for part in stripped.split(",")]
    if len(parts) < 3 or any(not part for part in parts):
        return False
    if any(re.search(r"\d", part) for part in parts):
        return False
    return all(re.fullmatch(r"[a-z_./ -]+", part) for part in parts)


def maybe_capture_device_name_header(line: str, args: argparse.Namespace, state: "BridgeState") -> bool:
    if state.last_device_name and state.last_device_name != args.device_name:
        return False
    if any(token in line for token in (":", "=", ",", "(", ")")):
        return False
    if not re.fullmatch(r"[A-Za-z][A-Za-z0-9 ._/-]{2,63}", line):
        return False
    if len(line.split()) < 2:
        return False
    lowered = line.lower()
    if not any(keyword in lowered for keyword in ("meter", "power", "cycle", "trainer")):
        return False
    state.last_device_name = line.strip()
    return True


def apply_key_value_metadata(values: dict[str, str], state: "BridgeState") -> None:
    battery_pct = values.get("battery_pct")
    if battery_pct is not None and (number := extract_number(battery_pct)) is not None:
        state.last_battery_pct = number

    battery_voltage = values.get("battery_voltage_v")
    if battery_voltage is not None and (number := extract_number(battery_voltage)) is not None:
        state.last_battery_voltage_v = number
    elif battery_pct is not None:
        voltage_match = re.search(r"\((?P<voltage>-?\d+(?:\.\d+)?)\s*V\)", battery_pct, re.IGNORECASE)
        if voltage_match:
            state.last_battery_voltage_v = float(voltage_match.group("voltage"))

    if (temperature := values.get("temperature_c")) is not None and (number := extract_number(temperature)) is not None:
        state.last_temperature_c = number
    if (offset := values.get("zero_offset_counts")) is not None and (number := extract_number(offset)) is not None:
        state.last_zero_offset_counts = int(number)
    if (multiplier := values.get("load_multiplier")) is not None and (number := extract_number(multiplier)) is not None:
        state.last_load_multiplier = number
    if (firmware := values.get("firmware")) is not None:
        state.last_firmware = firmware.strip()
    if (serial := values.get("serial")) is not None:
        serial_match = re.search(r"[A-Za-z0-9._-]+", serial)
        state.last_serial_id = normalize_serial_identifier(serial_match.group(0) if serial_match else serial.strip())
    if (device_name := values.get("device_name")) is not None:
        state.last_device_name = device_name.strip()
    if (tx_power := values.get("tx_power_dbm")) is not None and (number := extract_number(tx_power)) is not None:
        state.last_tx_power_dbm = number
    if (runtime_hours := values.get("runtime_hours_est")) is not None and (number := extract_number(runtime_hours)) is not None:
        state.last_runtime_hours_est = number
    elapsed_ms = extract_elapsed_value_ms(values)
    if elapsed_ms is not None:
        state.sync_history_elapsed(elapsed_ms)


def extract_session_row_values(line: str) -> dict[str, float | int] | None:
    session_match = SESSION_ROW_RE.match(line)
    if session_match:
        return {
            "crank_revs": int(session_match.group("revs")),
            "rotation_ms": int(session_match.group("rotation_ms")),
            "power_w": float(session_match.group("power")),
            "cadence_rpm": float(session_match.group("cadence")),
            "force_n": float(session_match.group("force")),
        }

    values = parse_key_value_pairs(line)
    required = ("crank_revs", "power_w", "cadence_rpm")
    if not all(key in values for key in required):
        return None

    parsed: dict[str, float | int] = {}
    for key in required:
        number = extract_number(values[key])
        if number is None:
            return None
        parsed[key] = int(number) if key == "crank_revs" else float(number)
    rotation_ms_value = values.get("rotation_ms")
    if rotation_ms_value is not None:
        rotation_ms_number = extract_number(rotation_ms_value)
        if rotation_ms_number is None:
            return None
        parsed["rotation_ms"] = int(rotation_ms_number)
    else:
        elapsed_ms_number = extract_elapsed_value_ms(values)
        cadence_rpm = float(parsed["cadence_rpm"])
        if elapsed_ms_number is not None:
            parsed["elapsed_ms"] = elapsed_ms_number
            if cadence_rpm > 0:
                parsed["rotation_ms"] = max(int(round(60000.0 / cadence_rpm)), 0)
            else:
                parsed["rotation_ms"] = 0
        else:
            return None
    if (force_value := values.get("force_n")) is not None and (number := extract_number(force_value)) is not None:
        parsed["force_n"] = float(number)
    return parsed


def extract_live_sample_values(line: str) -> dict[str, object] | None:
    values = parse_key_value_pairs(line)
    if not values:
        return None

    live: dict[str, object] = {}
    numeric_keys = {
        "power_w": "power_w",
        "cadence_rpm": "cadence_rpm",
        "torque_nm": "torque_nm",
        "speed_kph": "speed_kph",
        "crank_revs": "crank_revs",
        "packet_age_ms": "packet_age_ms",
    }
    for source_key, target_key in numeric_keys.items():
        if source_key not in values:
            continue
        number = extract_number(values[source_key])
        if number is None:
            continue
        live[target_key] = int(number) if target_key in {"crank_revs", "packet_age_ms"} else float(number)

    if "signal_quality" in values:
        live["signal_quality"] = values["signal_quality"].strip().lower()
    if "sample_timestamp" in values:
        live["sample_timestamp"] = values["sample_timestamp"]

    return live if "power_w" in live and "cadence_rpm" in live else None


def angular_speed_from_mps(mps: float, crank_radius_m: float) -> float:
    if crank_radius_m <= 0:
        return 0.0
    return mps / crank_radius_m


def cadence_from_mps(mps: float, crank_radius_m: float) -> float:
    angular_speed = angular_speed_from_mps(mps, crank_radius_m)
    if angular_speed <= 0:
        return 0.0
    return angular_speed * 60.0 / (2.0 * math.pi)


def torque_from_power(power_w: float, angular_speed: float) -> float:
    if angular_speed <= 0:
        return 0.0
    return power_w / angular_speed


def parse_history_start(value: str | None) -> datetime:
    if not value:
        return datetime.now(timezone.utc).astimezone()
    try:
        dt = datetime.fromisoformat(value)
    except ValueError as exc:
        raise SystemExit(f"Invalid --history-start value: {value}") from exc
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc).astimezone()
    return dt


def quality_from_counters(load_updates: int | None, gyro_updates: int | None) -> str:
    if load_updates is None or gyro_updates is None:
        return "good"
    if load_updates > 0 and gyro_updates > 0:
        return "excellent"
    if load_updates > 0 or gyro_updates > 0:
        return "good"
    return "fair"


def sanitize_firmware_line(line: str) -> str:
    sanitized = line.strip()
    if not sanitized:
        return ""

    previous = None
    while sanitized and sanitized != previous:
        previous = sanitized
        sanitized = LOG_PREFIX_RE.sub("", sanitized).lstrip()

    return sanitized


def parse_prefixed_timestamp(line: str, reference_dt: datetime) -> datetime | None:
    stripped = line.strip()
    if not stripped:
        return None

    token: str | None = None
    bracket_match = re.match(r"^\[(?P<token>[^\]]+)\]", stripped)
    if bracket_match:
        token = bracket_match.group("token").strip()
    else:
        plain_match = re.match(
            r"^(?P<token>\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:[.,]\d+)?(?:Z|[+-]\d{2}:\d{2})?|\d{2}:\d{2}:\d{2}(?:[.,]\d+)?)",
            stripped,
        )
        if plain_match:
            token = plain_match.group("token").strip()

    if not token:
        return None

    normalized = token.replace(",", ".")
    parsed: datetime | None = None

    if re.match(r"^\d{2}:\d{2}:\d{2}(?:\.\d+)?$", normalized):
        candidate = datetime.fromisoformat(f"{reference_dt.date().isoformat()}T{normalized}")
        parsed = candidate.replace(tzinfo=reference_dt.tzinfo)
        if parsed < reference_dt - timedelta(hours=12):
            parsed += timedelta(days=1)
    else:
        normalized = normalized.replace(" ", "T", 1)
        try:
            parsed = datetime.fromisoformat(normalized)
        except ValueError:
            return None
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=reference_dt.tzinfo)

    return parsed.astimezone(reference_dt.tzinfo or timezone.utc)


def parse_history_timestamp_value(value: object, reference_dt: datetime) -> datetime | None:
    if not isinstance(value, str):
        return None
    text = value.strip()
    if not text:
        return None
    epoch_match = re.fullmatch(
        r"(?P<number>-?\d+(?:\.\d+)?)(?:\s*(?P<unit>ms|msec|milliseconds?|s|sec|secs|seconds?))?",
        text,
        re.IGNORECASE,
    )
    if epoch_match:
        number = extract_number(epoch_match.group("number"))
        if number is None:
            return None
        unit = str(epoch_match.group("unit") or "").strip().lower()
        if unit in {"ms", "msec", "millisecond", "milliseconds"}:
            timestamp_seconds = number / 1000.0
        elif unit in {"s", "sec", "secs", "second", "seconds"}:
            timestamp_seconds = number
        else:
            digits = re.sub(r"\D", "", epoch_match.group("number"))
            timestamp_seconds = number / 1000.0 if len(digits) >= 13 else number
        try:
            parsed = datetime.fromtimestamp(timestamp_seconds, tz=timezone.utc)
        except (OverflowError, OSError, ValueError):
            return None
        return parsed.astimezone(reference_dt.tzinfo or timezone.utc)
    return parse_prefixed_timestamp(text, reference_dt)


def resolve_live_sample_timestamp(value: object, state: BridgeState) -> str | None:
    reference_dt = state.last_live_sample_at or datetime.now(timezone.utc).astimezone()
    parsed = parse_history_timestamp_value(value, reference_dt)
    if parsed is None:
        return None
    state.last_live_sample_at = parsed
    return parsed.isoformat(timespec="milliseconds")


def build_live_payload(
    *,
    args: argparse.Namespace,
    state: BridgeState,
    timestamp: str | None = None,
    power_w: float,
    cadence_rpm: float,
    torque_nm: float,
    speed_kph: float,
    crank_revs: int,
    signal_quality: str,
    packet_age_ms: int = 0,
    events: list[dict] | None = None,
) -> dict:
    state.last_crank_revs = crank_revs
    state.remember(power_w, cadence_rpm)

    return {
        "timestamp": timestamp or iso_now(),
        "source": {
            "mode": "bridge_serial",
            "status": "connected",
            "sample_rate_hz": 5,
        },
        "device": {
            "name": state.device_name(args),
            "firmware": state.firmware(args),
            "battery_pct": state.last_battery_pct,
            "temperature_c": state.last_temperature_c,
            "zero_offset_counts": state.last_zero_offset_counts,
            "battery_voltage_v": state.last_battery_voltage_v,
            "tx_power_dbm": state.tx_power_dbm(),
            "runtime_hours_est": state.runtime_hours_est(),
            "serial": state.serial_id(args),
        },
        "ride": {
            "power_w": round(power_w, 1),
            "cadence_rpm": round(cadence_rpm, 1),
            "torque_nm": round(torque_nm, 1),
            "speed_kph": round(speed_kph, 1),
            "balance_left_pct": 50.0,
            "crank_revs": crank_revs,
            "avg10_power_w": round(state.avg_power(10), 1),
            "avg60_power_w": round(state.avg_power(60), 1),
            "packet_age_ms": packet_age_ms,
            "signal_quality": signal_quality,
        },
        "quality": {
            "imu_sync": "locked",
            "temperature_compensation": "ready"
            if state.last_temperature_c is not None and state.last_zero_offset_counts is not None
            else "pending",
            "cadence_reference": "firmware_text",
            "power_model": "strain_multiplier"
            if state.last_load_multiplier is not None
            else "single_side_x2",
        },
        "workflow": {
            "recommended_step": "ride",
        },
        "session": state.current_session_payload(),
        "events": events
        or [
            {
                "time": iso_now(),
                "title": "Serial bridge update",
                "detail": "Incoming payload was normalized by serial_bridge.py.",
            }
        ],
    }


def build_history_snapshot(
    *,
    args: argparse.Namespace,
    state: BridgeState,
    recorded_at: str,
    power_w: float,
    cadence_rpm: float,
    torque_nm: float,
    speed_kph: float,
    crank_revs: int,
    packet_age_ms: int = 0,
    timestamp_source: str = "rotation_ms",
    timestamp_adjusted: bool = False,
) -> dict:
    session_key, session_label = state.ensure_history_session()
    return {
        "recorded_at": recorded_at,
        "timestamp_source": timestamp_source,
        "timestamp_adjusted": bool(timestamp_adjusted),
        "source": {
            "mode": args.history_source_mode,
            "status": "imported",
        },
        "device": {
            "name": state.device_name(args),
            "firmware": state.firmware(args),
            "battery_pct": state.last_battery_pct,
            "temperature_c": state.last_temperature_c,
            "zero_offset_counts": state.last_zero_offset_counts,
            "battery_voltage_v": state.last_battery_voltage_v,
            "tx_power_dbm": state.tx_power_dbm(),
            "runtime_hours_est": state.runtime_hours_est(),
            "serial": state.serial_id(args),
        },
        "ride": {
            "power_w": round(power_w, 1),
            "cadence_rpm": round(cadence_rpm, 1),
            "torque_nm": round(torque_nm, 1),
            "speed_kph": round(speed_kph, 1),
            "crank_revs": crank_revs,
            "packet_age_ms": packet_age_ms,
        },
        "session": {
            "key": session_key,
            "label": session_label,
            "source": state.history_session_source or ("firmware_marker" if state.history_session_explicit else "bridge_sequence"),
        },
    }


def build_history_snapshot_from_live_payload(
    *,
    args: argparse.Namespace,
    state: BridgeState,
    payload: dict,
    recorded_at: str,
    timestamp_source: str,
    timestamp_adjusted: bool = False,
) -> dict | None:
    ride = payload.get("ride")
    if not isinstance(ride, dict):
        return None

    power_w = extract_number(ride.get("power_w"))
    cadence_rpm = extract_number(ride.get("cadence_rpm"))
    torque_nm = extract_number(ride.get("torque_nm"))
    speed_kph = extract_number(ride.get("speed_kph"))
    crank_revs = ride.get("crank_revs")
    packet_age_ms = ride.get("packet_age_ms", 0)

    if power_w is None or cadence_rpm is None:
        return None
    if torque_nm is None:
        angular_speed = cadence_rpm * 2.0 * math.pi / 60.0
        torque_nm = torque_from_power(power_w, angular_speed)
    if speed_kph is None:
        speed_kph = 0.0

    try:
        crank_revs_int = int(crank_revs if crank_revs is not None else state.last_crank_revs)
    except (TypeError, ValueError):
        crank_revs_int = state.last_crank_revs
    try:
        packet_age_ms_int = int(packet_age_ms)
    except (TypeError, ValueError):
        packet_age_ms_int = 0

    snapshot = build_history_snapshot(
        args=args,
        state=state,
        recorded_at=recorded_at,
        power_w=power_w,
        cadence_rpm=cadence_rpm,
        torque_nm=torque_nm,
        speed_kph=speed_kph,
        crank_revs=crank_revs_int,
        packet_age_ms=packet_age_ms_int,
        timestamp_source=timestamp_source,
        timestamp_adjusted=timestamp_adjusted,
    )
    snapshot["session"] = normalize_session_payload(payload.get("session"), payload)
    return snapshot


def parse_firmware_line(line: str, args: argparse.Namespace, state: BridgeState) -> dict | bool | None:
    line = sanitize_firmware_line(line)
    if not line:
        return False

    if line == "Commands:":
        return False

    if line.startswith("avgForce, mps, power") or line.lower().startswith("revs,rotation_ms,power,cadence,force"):
        return False

    if is_firmware_csv_header(line):
        return False

    numbered_session_end_match = SESSION_NUMBERED_END_RE.match(line)
    if numbered_session_end_match:
        state.close_history_session(
            numbered_session_end_match.group("label"),
            normalize_session_marker_key(numbered_session_end_match.group("key")),
        )
        return False

    trailing_numbered_session_end_match = SESSION_TRAILING_NUMBERED_END_RE.match(line)
    if trailing_numbered_session_end_match:
        state.close_history_session(
            trailing_numbered_session_end_match.group("label"),
            normalize_session_marker_key(trailing_numbered_session_end_match.group("key")),
        )
        return False

    session_end_match = SESSION_END_RE.match(line)
    if session_end_match:
        state.close_history_session(session_end_match.group("label"))
        return False

    bare_numbered_session_end_match = SESSION_BARE_NUMBERED_END_RE.match(line)
    if bare_numbered_session_end_match:
        state.close_history_session(
            bare_numbered_session_end_match.group("label"),
            normalize_session_marker_key(bare_numbered_session_end_match.group("key")),
        )
        return False

    trailing_numbered_session_marker_match = SESSION_TRAILING_NUMBERED_MARKER_RE.match(line)
    if trailing_numbered_session_marker_match:
        state.sync_history_session(
            trailing_numbered_session_marker_match.group("label"),
            normalize_session_marker_key(trailing_numbered_session_marker_match.group("key")),
        )
        return False

    bare_numbered_session_marker_match = SESSION_BARE_NUMBERED_MARKER_RE.match(line)
    if bare_numbered_session_marker_match:
        state.sync_history_session(
            bare_numbered_session_marker_match.group("label"),
            normalize_session_marker_key(bare_numbered_session_marker_match.group("key")),
        )
        return False

    key_values = parse_key_value_pairs(line)
    pending_session_close: tuple[str | None, str | None] | None = None
    if key_values:
        apply_key_value_metadata(key_values, state)
        session_label = key_values.get("session_label")
        session_key = key_values.get("session_key")
        session_end = key_values.get("session_end")
        if session_label is not None or session_key is not None:
            state.sync_history_session(
                session_label.strip() if session_label is not None else None,
                normalize_session_marker_key(session_key),
            )
        if is_truthy_text(session_end):
            pending_session_close = (
                session_label.strip() if session_label is not None else None,
                normalize_session_marker_key(session_key),
            )

    monitor_match = MONITOR_RE.match(line)
    if monitor_match:
        mps = float(monitor_match.group("mps"))
        angular_speed = angular_speed_from_mps(mps, args.crank_radius_m)
        power_w = float(monitor_match.group("power"))
        cadence_rpm = cadence_from_mps(mps, args.crank_radius_m)
        torque_nm = torque_from_power(power_w, angular_speed)
        crank_revs = int(monitor_match.group("revs"))
        return build_live_payload(
            args=args,
            state=state,
            power_w=power_w,
            cadence_rpm=cadence_rpm,
            torque_nm=torque_nm,
            speed_kph=mps * 3.6,
            crank_revs=crank_revs,
            signal_quality=quality_from_counters(
                int(monitor_match.group("load")),
                int(monitor_match.group("zrot")),
            ),
        )

    stop_match = STOP_RE.match(line)
    if stop_match:
        return build_live_payload(
            args=args,
            state=state,
            power_w=float(stop_match.group("power")),
            # STOP rows indicate pedaling has ended, so keep the sample idle
            # instead of deriving a non-zero cadence from the stale monitor speed.
            cadence_rpm=0.0,
            torque_nm=0.0,
            speed_kph=0.0,
            crank_revs=state.last_crank_revs,
            signal_quality="good",
            events=[
                {
                    "time": iso_now(),
                    "title": "Pedaling stopped",
                    "detail": "Bridge parsed a STOP sample from firmware monitor output.",
                }
            ],
        )

    fake_match = FAKE_RE.match(line)
    if fake_match:
        return build_live_payload(
            args=args,
            state=state,
            power_w=float(fake_match.group("power")),
            cadence_rpm=0.0,
            torque_nm=0.0,
            speed_kph=0.0,
            crank_revs=int(fake_match.group("revs")),
            signal_quality="fair",
            events=[
                {
                    "time": iso_now(),
                    "title": "Fake power sample",
                    "detail": "Bridge parsed firmware fake test output.",
                }
            ],
        )

    session_values = extract_session_row_values(line)
    if session_values is not None:
        cadence_rpm = float(session_values["cadence_rpm"])
        angular_speed = cadence_rpm * 2.0 * math.pi / 60.0
        power_w = float(session_values["power_w"])
        payload = build_live_payload(
            args=args,
            state=state,
            power_w=power_w,
            cadence_rpm=cadence_rpm,
            torque_nm=torque_from_power(power_w, angular_speed),
            speed_kph=0.0,
            crank_revs=int(session_values["crank_revs"]),
            signal_quality="good",
            events=[
                {
                    "time": iso_now(),
                    "title": "Session row parsed",
                    "detail": "Bridge parsed firmware CSV session output.",
                }
            ],
        )
        if pending_session_close is not None:
            state.close_history_session(*pending_session_close)
        return payload

    live_values = extract_live_sample_values(line)
    if live_values is not None:
        power_w = float(live_values["power_w"])
        cadence_rpm = float(live_values["cadence_rpm"])
        speed_kph = float(live_values.get("speed_kph", 0.0))
        torque_nm = extract_number(live_values.get("torque_nm"))
        sample_timestamp = resolve_live_sample_timestamp(live_values.get("sample_timestamp"), state)
        if torque_nm is None:
            angular_speed = cadence_rpm * 2.0 * math.pi / 60.0
            torque_nm = torque_from_power(power_w, angular_speed)
        payload = build_live_payload(
            args=args,
            state=state,
            timestamp=sample_timestamp,
            power_w=power_w,
            cadence_rpm=cadence_rpm,
            torque_nm=torque_nm,
            speed_kph=speed_kph,
            crank_revs=int(live_values.get("crank_revs", state.last_crank_revs)),
            packet_age_ms=int(live_values.get("packet_age_ms", 0)),
            signal_quality=str(live_values.get("signal_quality", "good")),
            events=[
                {
                    "time": iso_now(),
                    "title": "Labeled sample parsed",
                    "detail": "Bridge parsed firmware key/value telemetry.",
                }
            ],
        )
        if pending_session_close is not None:
            state.close_history_session(*pending_session_close)
        return payload

    if key_values:
        if pending_session_close is not None:
            state.close_history_session(*pending_session_close)
        return False

    elapsed_match = ELAPSED_RE.match(line)
    if elapsed_match:
        state.sync_history_elapsed(parse_elapsed_ms(elapsed_match.group("elapsed")))
        return False

    battery_match = BATTERY_RE.search(line)
    if battery_match:
        state.last_battery_pct = float(battery_match.group("pct"))
        voltage_text = battery_match.group("voltage")
        if voltage_text is not None:
            state.last_battery_voltage_v = float(voltage_text)
        return False

    temp_match = TEMP_RE.search(line)
    if temp_match:
        state.last_temperature_c = float(temp_match.group("temp"))
        return False

    offset_match = OFFSET_RE.search(line)
    if offset_match:
        state.last_zero_offset_counts = int(offset_match.group("offset"))
        return False

    multiplier_match = MULTIPLIER_RE.search(line)
    if multiplier_match:
        state.last_load_multiplier = float(multiplier_match.group("mult"))
        return False

    firmware_match = FIRMWARE_RE.match(line)
    if firmware_match:
        state.last_firmware = firmware_match.group("firmware").strip()
        return False

    serial_match = SERIAL_RE.match(line)
    if serial_match:
        state.last_serial_id = normalize_serial_identifier(serial_match.group("serial"))
        return False

    device_name_match = DEVICE_NAME_RE.match(line)
    if device_name_match:
        state.last_device_name = device_name_match.group("name").strip()
        return False

    tx_power_match = TX_POWER_RE.match(line)
    if tx_power_match:
        state.last_tx_power_dbm = float(tx_power_match.group("dbm"))
        return False

    runtime_match = RUNTIME_HOURS_RE.match(line)
    if runtime_match:
        state.last_runtime_hours_est = float(runtime_match.group("hours"))
        return False

    numbered_session_marker_match = SESSION_NUMBERED_MARKER_RE.match(line)
    if numbered_session_marker_match:
        state.sync_history_session(
            numbered_session_marker_match.group("label"),
            normalize_session_marker_key(numbered_session_marker_match.group("key")),
        )
        return False

    session_marker_match = SESSION_MARKER_RE.match(line)
    if session_marker_match:
        state.sync_history_session(session_marker_match.group("label"))
        return False

    if maybe_capture_device_name_header(line, args, state):
        return False

    return None


def parse_firmware_history(lines, args: argparse.Namespace, state: BridgeState) -> list[dict]:
    history_started_at = parse_history_start(getattr(args, "history_start", None))
    history_items: list[dict] = []
    elapsed_ms = 0
    last_prefixed_dt = history_started_at
    last_recorded_dt: datetime | None = None

    for raw_line in lines:
        raw_text = raw_line.strip()
        if not raw_text:
            continue
        if (prefixed_dt := parse_prefixed_timestamp(raw_text, last_prefixed_dt)) is not None:
            last_prefixed_dt = prefixed_dt
        line = sanitize_firmware_line(raw_text)
        if not line:
            continue

        payload = parse_firmware_line(line, args, state)
        if payload is False:
            continue

        session_values = extract_session_row_values(line)
        if session_values is not None:
            state.ensure_history_session()
            key_values = parse_key_value_pairs(line)
            inline_dt = parse_history_timestamp_value(key_values.get("sample_timestamp"), last_prefixed_dt)
            if inline_dt is not None:
                last_prefixed_dt = inline_dt
            cadence_rpm = float(session_values["cadence_rpm"])
            angular_speed = cadence_rpm * 2.0 * math.pi / 60.0
            power_w = float(session_values["power_w"])
            rotation_ms = int(session_values["rotation_ms"])
            crank_revs = int(session_values["crank_revs"])
            fallback_elapsed_ms = elapsed_ms + max(rotation_ms, 0)
            fallback_dt = history_started_at + timedelta(milliseconds=fallback_elapsed_ms)
            pending_history_elapsed_ms = state.pending_history_elapsed_ms
            if inline_dt is not None:
                recorded_dt = inline_dt
                timestamp_source = "inline_timestamp"
            elif prefixed_dt is None:
                if pending_history_elapsed_ms is not None:
                    recorded_dt = history_started_at + timedelta(milliseconds=max(pending_history_elapsed_ms, 0))
                    timestamp_source = "elapsed_ms"
                else:
                    recorded_dt = fallback_dt
                    timestamp_source = "rotation_ms"
            else:
                recorded_dt = prefixed_dt
                timestamp_source = "prefixed"
            state.pending_history_elapsed_ms = None
            timestamp_adjusted = False
            if prefixed_dt is not None:
                if last_recorded_dt is not None and recorded_dt <= last_recorded_dt:
                    min_next_dt = last_recorded_dt + timedelta(milliseconds=max(rotation_ms, 0))
                    if recorded_dt < min_next_dt:
                        recorded_dt = min_next_dt
                        timestamp_adjusted = True
            recorded_at = iso_at(recorded_dt, timespec="milliseconds")
            history_items.append(
                build_history_snapshot(
                    args=args,
                    state=state,
                    recorded_at=recorded_at,
                    power_w=power_w,
                    cadence_rpm=cadence_rpm,
                    torque_nm=torque_from_power(power_w, angular_speed),
                    speed_kph=0.0,
                    crank_revs=crank_revs,
                    timestamp_source=timestamp_source,
                    timestamp_adjusted=timestamp_adjusted,
                )
            )
            state.last_crank_revs = crank_revs
            state.remember(power_w, cadence_rpm)
            last_recorded_dt = recorded_dt
            if timestamp_source == "elapsed_ms":
                elapsed_ms = max(pending_history_elapsed_ms or 0, 0)
            else:
                elapsed_ms = fallback_elapsed_ms
            continue

        if isinstance(payload, dict):
            key_values = parse_key_value_pairs(line)
            inline_dt = parse_history_timestamp_value(key_values.get("sample_timestamp"), last_prefixed_dt)
            if inline_dt is not None:
                last_prefixed_dt = inline_dt
            if inline_dt is not None:
                recorded_dt = inline_dt
                timestamp_source = "inline_timestamp"
            elif prefixed_dt is not None:
                recorded_dt = prefixed_dt
                timestamp_source = "prefixed"
            elif state.pending_history_elapsed_ms is not None:
                recorded_dt = history_started_at + timedelta(milliseconds=max(state.pending_history_elapsed_ms, 0))
                timestamp_source = "elapsed_ms"
            else:
                continue

            state.pending_history_elapsed_ms = None
            timestamp_adjusted = False
            if last_recorded_dt is not None and recorded_dt <= last_recorded_dt:
                min_next_dt = last_recorded_dt + timedelta(milliseconds=1)
                if recorded_dt < min_next_dt:
                    recorded_dt = min_next_dt
                    timestamp_adjusted = True

            history_item = build_history_snapshot_from_live_payload(
                args=args,
                state=state,
                payload=payload,
                recorded_at=iso_at(recorded_dt, timespec="milliseconds"),
                timestamp_source=timestamp_source,
                timestamp_adjusted=timestamp_adjusted,
            )
            if history_item is None:
                continue
            history_items.append(history_item)
            ride = payload.get("ride", {})
            if isinstance(ride, dict):
                try:
                    state.last_crank_revs = int(ride.get("crank_revs", state.last_crank_revs))
                except (TypeError, ValueError):
                    pass
                power_w = extract_number(ride.get("power_w"))
                cadence_rpm = extract_number(ride.get("cadence_rpm"))
                if power_w is not None and cadence_rpm is not None:
                    state.remember(power_w, cadence_rpm)
            last_recorded_dt = recorded_dt
            continue

        if payload is None:
            continue

    return history_items


def load_serial_module():
    try:
        import serial  # type: ignore
    except ImportError as exc:  # pragma: no cover - depends on local environment
        raise SystemExit(
            "pyserial is not installed. Run: py -3 -m pip install pyserial"
        ) from exc
    return serial


def iter_lines(args: argparse.Namespace):
    if args.stdin:
        for line in sys.stdin:
            yield line
        return

    if not args.port:
        raise SystemExit("A serial port is required unless --stdin is used.")

    serial = load_serial_module()
    with serial.Serial(args.port, args.baud, timeout=1) as ser:  # pragma: no cover - hardware path
        print(f"Listening on {args.port} @ {args.baud} baud")
        while True:
            raw = ser.readline()
            if not raw:
                continue
            yield raw.decode("utf-8", errors="replace")


def write_json(path: Path, payload: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")


def post_json(url: str, payload: dict) -> None:
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    request = urllib.request.Request(
        url,
        data=data,
        headers={"Content-Type": "application/json; charset=utf-8"},
        method="POST",
    )
    with urllib.request.urlopen(request, timeout=5) as response:
        response.read()


def compact_batch_timestamp(timestamp: str) -> str:
    return re.sub(r"[^0-9A-Za-z]+", "", str(timestamp or ""))


def build_history_import_payload(items: list[dict], args: argparse.Namespace) -> dict:
    captured_at = iso_now()
    source_name = "Serial bridge stdin" if getattr(args, "stdin", False) else f"Serial bridge {getattr(args, 'port', None) or 'unknown'}"
    source_file = (
        f"stdin://{quote(getattr(args, 'input_format', 'firmware-text'))}"
        if getattr(args, "stdin", False)
        else f"serial://{quote(str(getattr(args, 'port', None) or 'unknown'))}"
    )
    batch_id = f"bridge-history-{compact_batch_timestamp(captured_at)}"
    return {
        "items": items,
        "batch_id": batch_id,
        "captured_at": captured_at,
        "source": {
            "kind": "firmware_bridge",
            "name": source_name,
            "file": source_file,
        },
    }


def handle_history_payload(items: list[dict], args: argparse.Namespace) -> None:
    payload = build_history_import_payload(items, args)
    if args.target == "history-file":
        write_json(DEFAULT_HISTORY_FILE, payload)
    elif args.target == "history-http":
        post_json(args.url, payload)
    else:  # pragma: no cover - argparse guards this
        raise SystemExit(f"Unsupported history target: {args.target}")


def normalize_live(payload: dict, args: argparse.Namespace) -> dict:
    source = payload.get("source", {})
    device = payload.get("device", {})
    ride = payload.get("ride", {})
    quality = payload.get("quality", {})
    workflow = payload.get("workflow", {})
    session = payload.get("session", {})

    if not isinstance(source, dict):
        source = {}
    if not isinstance(device, dict):
        device = {}
    if not isinstance(ride, dict):
        ride = {}
    if not isinstance(quality, dict):
        quality = {}
    if not isinstance(workflow, dict):
        workflow = {}
    normalized_session = normalize_session_payload(session, payload)

    # Accept shorthand firmware-side payloads such as {"power": 250, "cadence": 88}
    if not ride:
        ride = {
            "power_w": first_present(payload.get("power"), payload.get("power_w")),
            "cadence_rpm": first_present(payload.get("cadence"), payload.get("cadence_rpm")),
            "torque_nm": first_present(payload.get("torque"), payload.get("torque_nm")),
            "speed_kph": first_present(payload.get("speed"), payload.get("speed_kph")),
            "balance_left_pct": payload.get("balance_left_pct"),
            "crank_revs": payload.get("crank_revs"),
            "avg10_power_w": first_present(payload.get("avg10_power_w"), payload.get("power"), payload.get("power_w")),
            "avg60_power_w": first_present(payload.get("avg60_power_w"), payload.get("power"), payload.get("power_w")),
            "packet_age_ms": first_present(payload.get("packet_age_ms"), payload.get("packet_age"), 0),
            "signal_quality": payload.get("signal_quality", payload.get("quality_status", "good")),
        }

    if not device:
        device = {
            "name": first_present(payload.get("device_name"), payload.get("device"), payload.get("name"), args.device_name),
            "firmware": payload.get("firmware", args.firmware),
            "battery_pct": first_present(payload.get("battery"), payload.get("battery_pct")),
            "battery_voltage_v": first_present(payload.get("battery_voltage_v"), payload.get("voltage")),
            "temperature_c": first_present(payload.get("temperature"), payload.get("temperature_c")),
            "zero_offset_counts": payload.get("zero_offset_counts"),
            "tx_power_dbm": first_present(payload.get("tx_power_dbm"), payload.get("tx_power"), -8),
            "runtime_hours_est": first_present(payload.get("runtime_hours_est"), payload.get("runtime_hours")),
            "serial": payload.get("serial", args.serial_id),
        }

    normalized_serial = normalize_serial_identifier(device.get("serial", args.serial_id))

    normalized = {
        "timestamp": payload.get("timestamp", iso_now()),
        "source": {
            "mode": source.get("mode", payload.get("source_mode", "bridge_serial")),
            "status": source.get("status", payload.get("source_status", "connected")),
            "sample_rate_hz": source.get("sample_rate_hz", first_present(payload.get("sample_rate_hz"), payload.get("sample_rate"), 5)),
        },
        "device": {
            "name": device.get("name", args.device_name),
            "firmware": device.get("firmware", args.firmware),
            "battery_pct": device.get("battery_pct"),
            "battery_voltage_v": device.get("battery_voltage_v"),
            "temperature_c": device.get("temperature_c"),
            "zero_offset_counts": device.get("zero_offset_counts"),
            "tx_power_dbm": device.get("tx_power_dbm", -8),
            "runtime_hours_est": device.get("runtime_hours_est", 0),
            "serial": normalized_serial,
        },
        "ride": {
            "power_w": ride.get("power_w", 0),
            "cadence_rpm": ride.get("cadence_rpm", 0),
            "torque_nm": ride.get("torque_nm", 0),
            "speed_kph": ride.get("speed_kph", 0),
            "balance_left_pct": ride.get("balance_left_pct"),
            "crank_revs": ride.get("crank_revs", 0),
            "avg10_power_w": ride.get("avg10_power_w", ride.get("power_w", 0)),
            "avg60_power_w": ride.get("avg60_power_w", ride.get("power_w", 0)),
            "packet_age_ms": ride.get("packet_age_ms", 0),
            "signal_quality": ride.get("signal_quality", "good"),
        },
        "quality": {
            "imu_sync": quality.get("imu_sync", payload.get("imu_sync", "unknown")),
            "temperature_compensation": quality.get("temperature_compensation", payload.get("temperature_compensation", "unknown")),
            "cadence_reference": quality.get("cadence_reference", payload.get("cadence_reference", "unknown")),
            "power_model": quality.get("power_model", payload.get("power_model", "unknown")),
        },
        "workflow": {
            "recommended_step": workflow.get("recommended_step", "ride"),
        },
        "session": normalized_session,
        "events": payload.get(
            "events",
            [
                {
                    "time": payload.get("timestamp", iso_now()),
                    "title": "Serial bridge update",
                    "detail": "Incoming payload was normalized by serial_bridge.py.",
                }
            ],
        ),
    }
    return normalized


def wrap_as_app(live_payload: dict) -> dict:
    return {
        "timestamp": live_payload["timestamp"],
        "brand": {
            "name": "Power Meter Console",
            "edition": "Commercial Preview",
        },
        "live": live_payload,
        "alerts": [],
        "sessions": {
            "summary": {
                "today_rides": 0,
                "today_distance_km": 0,
                "best_20min_w": 0,
                "weekly_tss": 0,
            },
            "items": [],
        },
        "devices": {
            "summary": {
                "online": 1,
                "total": 1,
                "needs_service": 0,
                "beta_firmware": 0,
            },
            "items": [],
        },
        "service": {
            "diagnostics": [],
            "queue": [],
            "workflow": live_payload.get("workflow", {}).get("recommended_step", "ride"),
        },
        "releases": {
            "current": {
                "version": live_payload["device"].get("firmware", "bridge-live"),
                "channel": "bridge",
                "rollout_pct": 0,
            },
            "pipeline": [],
        },
    }


def handle_payload(payload: dict, args: argparse.Namespace) -> None:
    live_payload = normalize_live(payload, args)

    if args.target == "live-file":
        write_json(DEFAULT_LIVE_FILE, live_payload)
    elif args.target == "app-file":
        write_json(DEFAULT_APP_FILE, wrap_as_app(live_payload))
    elif args.target == "live-http":
        post_json(args.url, live_payload)
    elif args.target == "app-http":
        post_json(args.url, wrap_as_app(live_payload))
    else:  # pragma: no cover - argparse guards this
        raise SystemExit(f"Unsupported target: {args.target}")


def main() -> None:
    args = parse_args()
    state = BridgeState()
    if args.target in {"history-file", "history-http"}:
        if args.input_format != "firmware-text":
            raise SystemExit("History targets currently require --input-format firmware-text.")
        items = parse_firmware_history(iter_lines(args), args, state)
        if not items:
            raise SystemExit("No firmware history rows were parsed from the input.")
        try:
            handle_history_payload(items, args)
            print(f"[{iso_now()}] bridged {len(items)} history snapshots")
        except urllib.error.URLError as exc:
            print(f"Bridge HTTP error: {exc}", file=sys.stderr)
        return

    for raw_line in iter_lines(args):
        line = raw_line.strip()
        if not line:
            continue
        payload: dict | bool | None = None

        if args.input_format in {"auto", "json"}:
            try:
                payload = json.loads(line)
            except json.JSONDecodeError:
                payload = None

        if payload is None and args.input_format in {"auto", "firmware-text"}:
            payload = parse_firmware_line(line, args, state)

        if payload is False:
            continue

        if payload is None:
            print(f"Skipped unsupported line: {line[:120]}", file=sys.stderr)
            continue

        try:
            handle_payload(payload, args)
            print(f"[{iso_now()}] bridged payload")
        except urllib.error.URLError as exc:
            print(f"Bridge HTTP error: {exc}", file=sys.stderr)


if __name__ == "__main__":
    main()
