from __future__ import annotations

import argparse
import csv
import json
import sqlite3
from contextlib import contextmanager
from copy import deepcopy
from datetime import datetime, timezone
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from io import StringIO
from pathlib import Path
from urllib.parse import parse_qs, urlencode, urlparse

ROOT = Path(__file__).resolve().parent
RUNTIME_DIR = ROOT / "runtime"
APP_FILE = RUNTIME_DIR / "app.json"
LIVE_FILE = RUNTIME_DIR / "live.json"
HISTORY_DB = RUNTIME_DIR / "history.db"
HISTORY_IMPORT_FILE = RUNTIME_DIR / "history-import.json"
HISTORY_IMPORT_SUMMARY_FILE = RUNTIME_DIR / "history-import-summary.json"

MAX_HISTORY_ROWS = 50000
SESSION_GAP_SECONDS = 300
ACTIVE_POWER_THRESHOLD_W = 30.0
ACTIVE_CADENCE_THRESHOLD_RPM = 20.0
LOW_BATTERY_THRESHOLD_PCT = 20.0
HIGH_TEMPERATURE_THRESHOLD_C = 50.0
HIGH_PACKET_AGE_THRESHOLD_MS = 1200.0

LAST_PERSISTED_SIGNATURE: tuple | None = None
LAST_HISTORY_IMPORT_FILE_SIGNATURE: tuple | None = None
INVALID_SESSION_MARKERS = {"-", "n/a", "na", "none", "null", "nil", "unknown"}
UTF16_LE_BOM = b"\xff\xfe"
UTF16_BE_BOM = b"\xfe\xff"
UTF8_BOM = b"\xef\xbb\xbf"


def iso_now() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def unwrap_markdown_code_fence(text: str) -> str:
    stripped = text.strip()
    if not stripped.startswith("```"):
        return text
    lines = stripped.splitlines()
    if len(lines) < 3:
        return text
    if not lines[-1].strip().startswith("```"):
        return text
    return "\n".join(lines[1:-1]).strip()


def looks_like_utf16_payload(raw: bytes) -> bool:
    if raw.startswith((UTF16_LE_BOM, UTF16_BE_BOM)):
        return True
    sample = raw[:200]
    if len(sample) < 4:
        return False
    even_nulls = sample[0::2].count(0)
    odd_nulls = sample[1::2].count(0)
    return even_nulls >= max(2, len(sample[0::2]) // 3) or odd_nulls >= max(2, len(sample[1::2]) // 3)


def decode_history_ingest_bytes(raw: bytes) -> str:
    if not raw:
        return ""
    if raw.startswith(UTF8_BOM):
        return raw.decode("utf-8-sig")
    if raw.startswith(UTF16_LE_BOM):
        return raw.decode("utf-16-le")
    if raw.startswith(UTF16_BE_BOM):
        return raw.decode("utf-16-be")
    if looks_like_utf16_payload(raw):
        sample = raw[:200]
        preferred = "utf-16-le" if sample[1::2].count(0) >= sample[0::2].count(0) else "utf-16-be"
        try:
            return raw.decode(preferred)
        except UnicodeDecodeError:
            fallback = "utf-16-be" if preferred == "utf-16-le" else "utf-16-le"
            return raw.decode(fallback)
    return raw.decode("utf-8-sig")


def parse_ts(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        return datetime.fromisoformat(value)
    except ValueError:
        return None


def to_float(value) -> float | None:
    if value is None or value == "":
        return None
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def to_int(value) -> int | None:
    number = to_float(value)
    if number is None:
        return None
    return int(round(number))


def clamp(value: float, low: float, high: float) -> float:
    return max(low, min(high, value))


def parse_limit_param(query: str, *, default: int, minimum: int = 1, maximum: int = 20000) -> int:
    raw_value = parse_qs(query).get("limit", [str(default)])[0]
    try:
        value = int(raw_value)
    except (TypeError, ValueError):
        return default
    return max(minimum, min(value, maximum))


def parse_text_param(query: str, name: str, *, maximum_length: int = 120) -> str | None:
    raw_value = parse_qs(query).get(name, [""])[0]
    value = str(raw_value or "").strip()
    if not value:
        return None
    return value[:maximum_length]


def age_seconds(value: str | None, *, now: datetime | None = None) -> float | None:
    dt = parse_ts(value)
    if dt is None:
        return None
    current = now or datetime.now().astimezone()
    return max(0.0, (current - dt.astimezone()).total_seconds())


def fmt_age(value: float | None) -> str:
    if value is None:
        return "-"
    if value < 1:
        return "<1 秒"
    if value < 60:
        return f"{value:.0f} 秒"
    return f"{value / 60.0:.1f} 分钟"


def write_json(path: Path, payload: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")


def normalize_session_key(value: object) -> str | None:
    if value is None:
        return None
    cleaned = str(value).strip()
    if not cleaned:
        return None
    if cleaned.casefold() in INVALID_SESSION_MARKERS:
        return None
    if cleaned.isdigit():
        return f"session-{cleaned}"
    return cleaned


def normalize_session_text(value: object) -> str | None:
    if value is None:
        return None
    cleaned = str(value).strip()
    return cleaned or None


def normalize_session_label(value: object) -> str | None:
    cleaned = normalize_session_text(value)
    if cleaned is None:
        return None
    if cleaned.casefold() in INVALID_SESSION_MARKERS:
        return None
    return cleaned


def normalize_device_serial(value: object) -> str | None:
    cleaned = normalize_session_text(value)
    if cleaned is None:
        return None
    if cleaned.casefold() in INVALID_SESSION_MARKERS:
        return None
    return cleaned


@contextmanager
def history_connection():
    RUNTIME_DIR.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(HISTORY_DB)
    conn.row_factory = sqlite3.Row
    try:
        yield conn
    finally:
        conn.close()


def init_history_db() -> None:
    with history_connection() as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS snapshots (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                recorded_at TEXT NOT NULL,
                source_mode TEXT,
                source_status TEXT,
                import_batch_id TEXT,
                import_captured_at TEXT,
                import_source_kind TEXT,
                import_source_name TEXT,
                import_source_file TEXT,
                timestamp_source TEXT,
                timestamp_adjusted INTEGER,
                session_key TEXT,
                session_label TEXT,
                session_source TEXT,
                serial TEXT,
                device_name TEXT,
                firmware TEXT,
                power_w REAL,
                cadence_rpm REAL,
                torque_nm REAL,
                speed_kph REAL,
                battery_pct REAL,
                temperature_c REAL,
                zero_offset_counts REAL,
                crank_revs INTEGER,
                packet_age_ms REAL
            )
            """
        )
        existing_columns = {row["name"] for row in conn.execute("PRAGMA table_info(snapshots)").fetchall()}
        required_columns = {
            "source_mode": "TEXT",
            "source_status": "TEXT",
            "import_batch_id": "TEXT",
            "import_captured_at": "TEXT",
            "import_source_kind": "TEXT",
            "import_source_name": "TEXT",
            "import_source_file": "TEXT",
            "timestamp_source": "TEXT",
            "timestamp_adjusted": "INTEGER",
            "session_key": "TEXT",
            "session_label": "TEXT",
            "session_source": "TEXT",
            "serial": "TEXT",
            "device_name": "TEXT",
            "firmware": "TEXT",
            "power_w": "REAL",
            "cadence_rpm": "REAL",
            "torque_nm": "REAL",
            "speed_kph": "REAL",
            "battery_pct": "REAL",
            "temperature_c": "REAL",
            "zero_offset_counts": "REAL",
            "crank_revs": "INTEGER",
            "packet_age_ms": "REAL",
        }
        for column, column_type in required_columns.items():
            if column not in existing_columns:
                conn.execute(f"ALTER TABLE snapshots ADD COLUMN {column} {column_type}")
        conn.execute(
            """
            DELETE FROM snapshots
            WHERE id NOT IN (
                SELECT MIN(id)
                FROM snapshots
                GROUP BY
                    recorded_at,
                    COALESCE(serial, ''),
                    COALESCE(firmware, ''),
                    COALESCE(source_mode, ''),
                    COALESCE(session_key, ''),
                    COALESCE(crank_revs, -1),
                    COALESCE(power_w, -1)
            )
            """
        )
        conn.execute(
            """
            CREATE UNIQUE INDEX IF NOT EXISTS idx_snapshots_identity
            ON snapshots(
                recorded_at,
                COALESCE(serial, ''),
                COALESCE(firmware, ''),
                COALESCE(source_mode, ''),
                COALESCE(session_key, ''),
                COALESCE(crank_revs, -1),
                COALESCE(power_w, -1)
            )
            """
        )
        conn.commit()


def snapshot_signature(live_payload: dict) -> tuple | None:
    device = live_payload.get("device", {})
    ride = live_payload.get("ride", {})
    session = live_payload.get("session", {})
    timestamp = live_payload.get("timestamp")
    serial = device.get("serial")
    firmware = device.get("firmware")
    source_mode = live_payload.get("source", {}).get("mode")
    session_key = session.get("key")
    crank_revs = ride.get("crank_revs")
    power_w = ride.get("power_w")
    if timestamp is None and serial is None and crank_revs is None and power_w is None:
        return None
    return (timestamp, serial, firmware, source_mode, session_key, crank_revs, power_w)


def insert_snapshot(conn: sqlite3.Connection, live_payload: dict) -> bool:
    source = live_payload.get("source", {})
    device = live_payload.get("device", {})
    ride = live_payload.get("ride", {})
    session = live_payload.get("session", {})
    if snapshot_signature(live_payload) is None:
        return False

    cursor = conn.execute(
        """
        INSERT OR IGNORE INTO snapshots (
            recorded_at, source_mode, source_status, import_batch_id, import_captured_at, import_source_kind, import_source_name, import_source_file,
            timestamp_source, timestamp_adjusted, session_key, session_label, session_source,
            serial, device_name, firmware, power_w, cadence_rpm, torque_nm, speed_kph, battery_pct, temperature_c,
            zero_offset_counts, crank_revs, packet_age_ms
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            live_payload.get("timestamp", iso_now()),
            source.get("mode"),
            source.get("status"),
            live_payload.get("import_batch_id"),
            live_payload.get("import_captured_at"),
            live_payload.get("import_source_kind"),
            live_payload.get("import_source_name"),
            live_payload.get("import_source_file"),
            live_payload.get("timestamp_source"),
            1 if live_payload.get("timestamp_adjusted") else 0,
            session.get("key"),
            session.get("label"),
            session.get("source"),
            device.get("serial"),
            device.get("name"),
            device.get("firmware"),
            ride.get("power_w"),
            ride.get("cadence_rpm"),
            ride.get("torque_nm"),
            ride.get("speed_kph"),
            device.get("battery_pct"),
            device.get("temperature_c"),
            device.get("zero_offset_counts"),
            ride.get("crank_revs"),
            ride.get("packet_age_ms"),
        ),
    )
    return cursor.rowcount > 0


def persist_live_snapshot(live_payload: dict) -> None:
    global LAST_PERSISTED_SIGNATURE

    signature = snapshot_signature(live_payload)
    if signature is None or signature == LAST_PERSISTED_SIGNATURE:
        return

    with history_connection() as conn:
        inserted = insert_snapshot(conn, live_payload)
        conn.commit()
    LAST_PERSISTED_SIGNATURE = signature

    if inserted:
        prune_history_rows(MAX_HISTORY_ROWS)


def normalize_history_snapshot(payload: dict) -> dict | None:
    if not isinstance(payload, dict):
        return None

    timestamp = payload.get("timestamp") or payload.get("recorded_at")
    if not timestamp:
        return None

    source = payload.get("source")
    if not isinstance(source, dict):
        source = {"mode": payload.get("source_mode", "history_import"), "status": payload.get("source_status", "imported")}
    else:
        source = {
            "mode": source.get("mode", payload.get("source_mode", "history_import")),
            "status": source.get("status", payload.get("source_status", "imported")),
        }
    device = payload.get("device")
    if not isinstance(device, dict):
        device = {
            "serial": normalize_device_serial(payload.get("serial")),
            "name": payload.get("device_name"),
            "firmware": payload.get("firmware"),
            "battery_pct": payload.get("battery_pct"),
            "temperature_c": payload.get("temperature_c"),
            "zero_offset_counts": payload.get("zero_offset_counts"),
        }
    else:
        device = {
            "serial": normalize_device_serial(device.get("serial") or payload.get("serial")),
            "name": device.get("name") or payload.get("device_name"),
            "firmware": device.get("firmware") or payload.get("firmware"),
            "battery_pct": device.get("battery_pct") if device.get("battery_pct") is not None else payload.get("battery_pct"),
            "temperature_c": device.get("temperature_c") if device.get("temperature_c") is not None else payload.get("temperature_c"),
            "zero_offset_counts": (
                device.get("zero_offset_counts")
                if device.get("zero_offset_counts") is not None
                else payload.get("zero_offset_counts")
            ),
        }
    ride = payload.get("ride")
    if not isinstance(ride, dict):
        ride = {
            "power_w": payload.get("power_w"),
            "cadence_rpm": payload.get("cadence_rpm"),
            "torque_nm": payload.get("torque_nm"),
            "speed_kph": payload.get("speed_kph"),
            "crank_revs": payload.get("crank_revs"),
            "packet_age_ms": payload.get("packet_age_ms"),
        }
    else:
        ride = {
            "power_w": ride.get("power_w") if ride.get("power_w") is not None else payload.get("power_w"),
            "cadence_rpm": ride.get("cadence_rpm") if ride.get("cadence_rpm") is not None else payload.get("cadence_rpm"),
            "torque_nm": ride.get("torque_nm") if ride.get("torque_nm") is not None else payload.get("torque_nm"),
            "speed_kph": ride.get("speed_kph") if ride.get("speed_kph") is not None else payload.get("speed_kph"),
            "crank_revs": ride.get("crank_revs") if ride.get("crank_revs") is not None else payload.get("crank_revs"),
            "packet_age_ms": ride.get("packet_age_ms") if ride.get("packet_age_ms") is not None else payload.get("packet_age_ms"),
        }
    session = payload.get("session")
    if not isinstance(session, dict):
        session = {}
    session = {
        "key": normalize_session_key(session.get("key", payload.get("session_key"))),
        "label": normalize_session_label(session.get("label", payload.get("session_label"))),
        "source": normalize_session_text(session.get("source", payload.get("session_source"))),
    }

    return {
        "timestamp": timestamp,
        "source": source,
        "device": device,
        "ride": ride,
        "session": session,
        "import_batch_id": normalize_session_text(payload.get("import_batch_id")),
        "import_captured_at": normalize_session_text(payload.get("import_captured_at")),
        "import_source_kind": normalize_session_text(payload.get("import_source_kind")),
        "import_source_name": normalize_session_text(payload.get("import_source_name")),
        "import_source_file": normalize_session_text(payload.get("import_source_file")),
        "timestamp_source": payload.get("timestamp_source"),
        "timestamp_adjusted": payload.get("timestamp_adjusted"),
    }


def parse_history_import_text(text: str) -> object:
    stripped = unwrap_markdown_code_fence(text.lstrip("\ufeff")).strip()
    if not stripped:
        return {}
    try:
        return json.loads(stripped)
    except json.JSONDecodeError as json_error:
        metadata: dict[str, object] = {"_parse_stats": {"format": "ndjson", "received": 0, "invalid_items": 0}}
        items: list[object] = []
        for raw_line in stripped.splitlines():
            line = raw_line.strip()
            if not line:
                continue
            try:
                parsed_line = json.loads(line)
            except json.JSONDecodeError:
                metadata["_parse_stats"]["received"] += 1
                metadata["_parse_stats"]["invalid_items"] += 1
                continue
            if isinstance(parsed_line, list):
                metadata["_parse_stats"]["received"] += len(parsed_line)
                items.extend(parsed_line)
                continue
            if isinstance(parsed_line, dict):
                metadata.update(extract_history_import_metadata(parsed_line))
                if is_history_metadata_only(parsed_line):
                    continue
                line_items = extract_history_items(parsed_line)
                if line_items:
                    metadata["_parse_stats"]["received"] += len(line_items)
                    items.extend(line_items)
                    continue
                if looks_like_history_item(parsed_line):
                    metadata["_parse_stats"]["received"] += 1
                    items.append(parsed_line)
                    continue
                continue
            metadata["_parse_stats"]["received"] += 1
            metadata["_parse_stats"]["invalid_items"] += 1
        if not items and not metadata.get("source_kind") and not metadata.get("source_name") and not metadata.get("batch_id"):
            raise json_error
        metadata["items"] = items
        return metadata


def detect_history_delimiter(sample: str) -> str | None:
    candidate = sample.lstrip("\ufeff").strip()
    if not candidate:
        return None
    lines = [line for line in candidate.splitlines() if line.strip()]
    if len(lines) < 2:
        return None
    header = lines[0]
    if header.startswith("{") or header.startswith("["):
        return None
    for delimiter in ("\t", ",", ";"):
        if delimiter not in header:
            continue
        fields = [part.strip() for part in header.split(delimiter)]
        if len(fields) < 2 or any(not field for field in fields):
            continue
        if any(field.startswith("{") for field in fields):
            continue
        return delimiter
    return None


def parse_delimited_history_import_text(
    text: str,
    *,
    options: dict[str, str] | None = None,
    delimiter: str | None = None,
) -> object:
    stripped = unwrap_markdown_code_fence(text.lstrip("\ufeff")).strip()
    if not stripped:
        return {}

    resolved = options or {}
    actual_delimiter = delimiter or detect_history_delimiter(stripped)
    if actual_delimiter is None:
        raise ValueError("No delimited history header was detected in the request body.")

    reader = csv.DictReader(StringIO(stripped), delimiter=actual_delimiter)
    if not reader.fieldnames:
        raise ValueError("Delimited history payload is missing a header row.")

    items: list[dict[str, object]] = []
    invalid_items = 0
    received = 0
    for raw_row in reader:
        if not isinstance(raw_row, dict):
            continue
        row = {
            str(key or "").strip(): (str(value).strip() if value is not None else "")
            for key, value in raw_row.items()
            if str(key or "").strip()
        }
        if not any(value for value in row.values()):
            continue
        received += 1
        if looks_like_history_item(row):
            items.append(row)
        else:
            invalid_items += 1

    if not items:
        raise ValueError("No history rows were parsed from the delimited request body.")

    captured_at = iso_now()
    source_file = resolved.get("source_file") or (
        "inline://history-tsv" if actual_delimiter == "\t" else "inline://history-csv"
    )
    return {
        "items": items,
        "batch_id": f"history-delimited-{compact_batch_timestamp(captured_at)}",
        "captured_at": captured_at,
        "source": {
            "kind": "history_tsv" if actual_delimiter == "\t" else "history_csv",
            "name": resolved.get("source_name", "API history delimited"),
            "file": source_file,
        },
        "_parse_stats": {
            "format": "tsv" if actual_delimiter == "\t" else "csv",
            "received": received,
            "invalid_items": invalid_items,
        },
    }


def compact_batch_timestamp(timestamp: str) -> str:
    return "".join(char for char in str(timestamp or "") if char.isalnum())


def parse_history_ingest_query(query: str) -> dict[str, str]:
    values: dict[str, str] = {}
    for key in (
        "input_format",
        "history_start",
        "history_source_mode",
        "device_name",
        "firmware",
        "serial_id",
        "source_kind",
        "source_name",
        "source_file",
    ):
        value = parse_text_param(query, key, maximum_length=240)
        if value is not None:
            values[key] = value
    return values


def apply_history_ingest_source_overrides(payload: object, *, options: dict[str, str] | None = None) -> object:
    resolved = options or {}
    if not isinstance(payload, dict):
        return payload
    source = payload.get("source")
    source_map = dict(source) if isinstance(source, dict) else {}
    if resolved.get("source_kind"):
        source_map["kind"] = resolved["source_kind"]
    if resolved.get("source_name"):
        source_map["name"] = resolved["source_name"]
    if resolved.get("source_file"):
        source_map["file"] = resolved["source_file"]
    if source_map:
        payload = dict(payload)
        payload["source"] = source_map
    return payload


def parse_firmware_history_import_text(text: str, *, options: dict[str, str] | None = None) -> object:
    import serial_bridge

    resolved = options or {}
    args = argparse.Namespace(
        device_name=resolved.get("device_name", "Cycle Power Meter"),
        firmware=resolved.get("firmware", "bridge-live"),
        crank_radius_m=serial_bridge.DEFAULT_CRANK_RADIUS_M,
        serial_id=resolved.get("serial_id", "unknown"),
        history_start=resolved.get("history_start"),
        history_source_mode=resolved.get("history_source_mode", "firmware_csv"),
    )
    items = serial_bridge.parse_firmware_history(text.splitlines(), args, serial_bridge.BridgeState())
    if not items:
        raise ValueError("No firmware history rows were parsed from the request body.")
    captured_at = iso_now()
    return {
        "items": items,
        "batch_id": f"firmware-text-{compact_batch_timestamp(captured_at)}",
        "captured_at": captured_at,
        "source": {
            "kind": resolved.get("source_kind", "firmware_text"),
            "name": resolved.get("source_name", "API firmware text"),
            "file": resolved.get("source_file", "inline://firmware-text"),
        },
    }


def parse_history_ingest_request_body(raw: bytes, *, query: str = "") -> object:
    text = decode_history_ingest_bytes(raw)
    options = parse_history_ingest_query(query)
    input_format = str(options.get("input_format", "auto")).strip().lower()
    if input_format == "firmware-text":
        return parse_firmware_history_import_text(text, options=options)
    if input_format == "csv":
        return parse_delimited_history_import_text(text, options=options, delimiter=",")
    if input_format == "tsv":
        return parse_delimited_history_import_text(text, options=options, delimiter="\t")
    try:
        return apply_history_ingest_source_overrides(parse_history_import_text(text), options=options)
    except json.JSONDecodeError:
        if input_format == "json":
            raise
        try:
            return parse_delimited_history_import_text(text, options=options)
        except ValueError:
            return parse_firmware_history_import_text(text, options=options)


def normalize_history_batch(payload: object) -> list[dict]:
    items = extract_history_items(payload)
    batch_metadata = extract_history_import_metadata(payload)

    normalized: list[dict] = []
    for item in items:
        snapshot = normalize_history_snapshot(item)
        if snapshot is not None:
            for key, target in (
                ("batch_id", "import_batch_id"),
                ("captured_at", "import_captured_at"),
                ("source_kind", "import_source_kind"),
                ("source_name", "import_source_name"),
                ("source_file", "import_source_file"),
            ):
                if batch_metadata.get(key) and not snapshot.get(target):
                    snapshot[target] = batch_metadata[key]
            normalized.append(snapshot)
    return normalized


def looks_like_history_item(payload: object) -> bool:
    if not isinstance(payload, dict):
        return False
    scalar_fields = {
        "timestamp",
        "recorded_at",
        "power_w",
        "power",
        "cadence_rpm",
        "cadence",
        "torque_nm",
        "torque",
        "speed_kph",
        "speed",
        "crank_revs",
        "serial",
        "firmware",
        "source_mode",
        "source_status",
        "session_key",
        "session_label",
    }
    if any(payload.get(key) is not None for key in scalar_fields):
        return True
    return any(isinstance(payload.get(key), dict) for key in ("source", "device", "ride", "session"))


def is_history_metadata_only(payload: object) -> bool:
    if not isinstance(payload, dict):
        return False
    if payload.get("timestamp") or payload.get("recorded_at"):
        return False
    scalar_fields = {
        "power_w",
        "power",
        "cadence_rpm",
        "cadence",
        "torque_nm",
        "torque",
        "speed_kph",
        "speed",
        "crank_revs",
        "serial",
        "firmware",
        "source_mode",
        "source_status",
        "session_key",
        "session_label",
    }
    if any(payload.get(key) is not None for key in scalar_fields):
        return False
    return not any(isinstance(payload.get(key), dict) for key in ("device", "ride", "session"))


def extract_history_items(payload: object) -> list[object]:
    if isinstance(payload, list):
        return payload
    if isinstance(payload, dict):
        for key in ("items", "rows", "records", "samples", "snapshots"):
            value = payload.get(key)
            if isinstance(value, list):
                return value
        for key in ("history", "data", "payload", "batch"):
            container = payload.get(key)
            if not isinstance(container, dict):
                continue
            for nested_key in ("items", "rows", "records", "samples", "snapshots"):
                value = container.get(nested_key)
                if isinstance(value, list):
                    return value
        if looks_like_history_item(payload):
            return [payload]
    return []


def has_session_marker_payload(session: dict | None) -> bool:
    if not isinstance(session, dict):
        return False
    return bool(str(session.get("key") or "").strip() or str(session.get("label") or "").strip())


def normalize_session_source(value: object) -> str | None:
    text = str(value or "").strip()
    return text or None


def is_raw_timestamp_source(value: object) -> bool:
    return str(value or "").strip().lower() in {"prefixed", "inline_timestamp"}


def is_derived_timestamp_source(value: object) -> bool:
    return str(value or "").strip().lower() in {"rotation_ms", "derived", "fallback"}


def format_session_marker_display(key: object, label: object) -> str:
    label_text = str(label or "").strip()
    if label_text:
        return label_text
    key_text = str(key or "").strip()
    if key_text:
        return key_text
    return "-"


def summarize_history_session_count(summary: dict | None) -> int:
    if not isinstance(summary, dict):
        return 0
    explicit_count = int(summary.get("explicit_session_count", 0) or 0)
    marker_count = int(summary.get("session_marker_count", 0) or 0)
    return max(explicit_count, marker_count)


def summarize_history_device_provenance(items: list[dict]) -> list[dict]:
    grouped: dict[str, dict] = {}
    for item in items:
        device = item.get("device") if isinstance(item.get("device"), dict) else {}
        source = item.get("source") if isinstance(item.get("source"), dict) else {}
        session = item.get("session") if isinstance(item.get("session"), dict) else {}
        serial = str(device.get("serial") or "").strip() or None
        device_name = str(device.get("name") or "").strip() or None
        firmware = str(device.get("firmware") or "").strip() or None
        session_key = str(session.get("key") or "").strip() or None
        session_label = str(session.get("label") or "").strip() or None
        session_source = normalize_session_source(session.get("source"))
        import_batch_id = str(item.get("import_batch_id") or "").strip() or None
        import_source_file = str(item.get("import_source_file") or "").strip() or None
        identity, _display_name, identity_source, _owner = build_device_registry_identity(
            serial=serial,
            device_name=device_name,
            firmware=firmware,
            session_label=session_label,
            import_batch_id=import_batch_id,
            import_source_file=import_source_file,
        )
        identity = identity or "unknown"
        group = grouped.setdefault(
            identity,
            {
                "identity": identity,
                "identity_source": identity_source,
                "serial": serial,
                "device_name": device_name,
                "rows": 0,
                "earliest_recorded_at": None,
                "latest_recorded_at": None,
                "latest_source_mode": None,
                "latest_source_status": None,
                "latest_firmware": firmware,
                "firmware_versions": set(),
                "source_modes": set(),
                "source_statuses": set(),
                "prefixed_timestamp_rows": 0,
                "derived_timestamp_rows": 0,
                "timestamp_adjustment_rows": 0,
                "session_marker_labels": set(),
                "session_marker_keys": set(),
                "session_sources": set(),
                "bridge_sequence_session_keys": set(),
                "elapsed_reset_session_keys": set(),
                "latest_session_key": session_key,
                "latest_session_label": session_label,
                "latest_import_batch_id": import_batch_id,
                "latest_import_source_file": import_source_file,
            },
        )
        group["rows"] += 1
        timestamp = item.get("timestamp")
        if timestamp:
            if group["earliest_recorded_at"] is None or timestamp < group["earliest_recorded_at"]:
                group["earliest_recorded_at"] = timestamp
            if group["latest_recorded_at"] is None or timestamp >= group["latest_recorded_at"]:
                group["latest_recorded_at"] = timestamp
                group["latest_source_mode"] = source.get("mode")
                group["latest_source_status"] = source.get("status")
                group["latest_firmware"] = firmware or group["latest_firmware"]
                group["latest_session_key"] = session_key
                group["latest_session_label"] = session_label
                group["latest_import_batch_id"] = import_batch_id or group["latest_import_batch_id"]
                group["latest_import_source_file"] = import_source_file or group["latest_import_source_file"]
        if firmware:
            group["firmware_versions"].add(firmware)
        if source.get("mode"):
            group["source_modes"].add(str(source.get("mode")))
        if source.get("status"):
            group["source_statuses"].add(str(source.get("status")))
        timestamp_source = item.get("timestamp_source")
        if is_raw_timestamp_source(timestamp_source):
            group["prefixed_timestamp_rows"] += 1
        elif is_derived_timestamp_source(timestamp_source):
            group["derived_timestamp_rows"] += 1
        if item.get("timestamp_adjusted"):
            group["timestamp_adjustment_rows"] += 1
        if session_key:
            group["session_marker_keys"].add(session_key)
            if session_source == "bridge_sequence":
                group["bridge_sequence_session_keys"].add(session_key)
            elif session_source == "elapsed_reset":
                group["elapsed_reset_session_keys"].add(session_key)
        marker_label = format_session_marker_display(session_key, session_label)
        if marker_label != "-":
            group["session_marker_labels"].add(marker_label)
        if session_source:
            group["session_sources"].add(session_source)

    result: list[dict] = []
    for group in grouped.values():
        result.append(
            {
                "identity": group["identity"],
                "identity_source": group["identity_source"],
                "serial": group["serial"],
                "device_name": group["device_name"],
                "rows": group["rows"],
                "earliest_recorded_at": group["earliest_recorded_at"],
                "latest_recorded_at": group["latest_recorded_at"],
                "latest_source_mode": group["latest_source_mode"],
                "latest_source_status": group["latest_source_status"],
                "latest_firmware": group["latest_firmware"],
                "firmware_versions": sorted(group["firmware_versions"])[:4],
                "source_modes": sorted(group["source_modes"])[:4],
                "source_statuses": sorted(group["source_statuses"])[:4],
                "prefixed_timestamp_rows": group["prefixed_timestamp_rows"],
                "derived_timestamp_rows": group["derived_timestamp_rows"],
                "timestamp_adjustment_rows": group["timestamp_adjustment_rows"],
                "session_marker_count": len(group["session_marker_labels"]),
                "session_marker_labels": sorted(group["session_marker_labels"])[:4],
                "session_marker_keys": sorted(group["session_marker_keys"])[:4],
                "session_sources": sorted(group["session_sources"])[:4],
                "bridge_sequence_session_count": len(group["bridge_sequence_session_keys"]),
                "elapsed_reset_session_count": len(group["elapsed_reset_session_keys"]),
                "latest_session_key": group["latest_session_key"],
                "latest_session_label": group["latest_session_label"],
                "latest_import_batch_id": group["latest_import_batch_id"],
                "latest_import_source_file": group["latest_import_source_file"],
            }
        )
    result.sort(key=lambda item: ((item.get("latest_recorded_at") or ""), (item.get("identity") or "")), reverse=True)
    return result


def summarize_history_batch(payload: object) -> dict:
    raw_items = extract_history_items(payload)
    batch_metadata = extract_history_import_metadata(payload)
    parse_stats = payload.get("_parse_stats") if isinstance(payload, dict) else {}
    if not isinstance(parse_stats, dict):
        parse_stats = {}
    normalized: list[dict] = []
    missing_timestamp = 0
    invalid_items = int(parse_stats.get("invalid_items", 0) or 0)
    signatures: set[tuple] = set()
    duplicate_candidates = 0
    prefixed_timestamp_rows = 0
    derived_timestamp_rows = 0
    timestamp_adjustment_rows = 0

    for item in raw_items:
        if not isinstance(item, dict):
            invalid_items += 1
            continue
        if not (item.get("timestamp") or item.get("recorded_at")):
            missing_timestamp += 1
            continue
        snapshot = normalize_history_snapshot(item)
        if snapshot is None:
            invalid_items += 1
            continue
        for key, target in (
            ("batch_id", "import_batch_id"),
            ("captured_at", "import_captured_at"),
            ("source_kind", "import_source_kind"),
            ("source_name", "import_source_name"),
            ("source_file", "import_source_file"),
        ):
            if batch_metadata.get(key) and not snapshot.get(target):
                snapshot[target] = batch_metadata[key]
        timestamp_source = item.get("timestamp_source")
        if is_raw_timestamp_source(timestamp_source):
            prefixed_timestamp_rows += 1
        elif is_derived_timestamp_source(timestamp_source):
            derived_timestamp_rows += 1
        if item.get("timestamp_adjusted"):
            timestamp_adjustment_rows += 1
        signature = snapshot_signature(snapshot)
        if signature in signatures:
            duplicate_candidates += 1
        elif signature is not None:
            signatures.add(signature)
        normalized.append(snapshot)

    source_modes = sorted({str(item.get("source", {}).get("mode")) for item in normalized if item.get("source", {}).get("mode")})
    source_statuses = sorted(
        {str(item.get("source", {}).get("status")) for item in normalized if item.get("source", {}).get("status")}
    )
    serials = sorted({str(item.get("device", {}).get("serial")) for item in normalized if item.get("device", {}).get("serial")})
    missing_serial_rows = sum(1 for item in normalized if not str(item.get("device", {}).get("serial") or "").strip())
    firmware_versions = sorted(
        {str(item.get("device", {}).get("firmware")) for item in normalized if item.get("device", {}).get("firmware")}
    )
    recorded_at_values = sorted(item.get("timestamp") for item in normalized if item.get("timestamp"))
    earliest_recorded_at = recorded_at_values[0] if recorded_at_values else None
    latest_recorded_at = recorded_at_values[-1] if recorded_at_values else None
    explicit_session_keys = sorted(
        {
            str(item.get("session", {}).get("key"))
            for item in normalized
            if item.get("session", {}).get("key") and normalize_session_source(item.get("session", {}).get("source")) != "bridge_sequence" and normalize_session_source(item.get("session", {}).get("source")) != "elapsed_reset"
        }
    )
    explicit_session_labels = sorted(
        {str(item.get("session", {}).get("label")) for item in normalized if item.get("session", {}).get("label")}
    )
    imported_session_rows = sum(
        1
        for item in normalized
        if item.get("session", {}).get("key")
        and normalize_session_source(item.get("session", {}).get("source")) not in {"bridge_sequence", "elapsed_reset"}
    )
    session_marker_rows = sum(1 for item in normalized if has_session_marker_payload(item.get("session")))
    bridge_sequence_rows = sum(
        1
        for item in normalized
        if has_session_marker_payload(item.get("session"))
        and normalize_session_source(item.get("session", {}).get("source")) == "bridge_sequence"
    )
    elapsed_reset_rows = sum(
        1
        for item in normalized
        if has_session_marker_payload(item.get("session"))
        and normalize_session_source(item.get("session", {}).get("source")) == "elapsed_reset"
    )
    session_markers = {
        (
            str(item.get("session", {}).get("key") or "").strip(),
            str(item.get("session", {}).get("label") or "").strip(),
        )
        for item in normalized
        if has_session_marker_payload(item.get("session"))
    }
    bridge_sequence_session_keys = sorted(
        {
            str(item.get("session", {}).get("key") or "").strip()
            for item in normalized
            if str(item.get("session", {}).get("key") or "").strip()
            and normalize_session_source(item.get("session", {}).get("source")) == "bridge_sequence"
        }
    )
    elapsed_reset_session_keys = sorted(
        {
            str(item.get("session", {}).get("key") or "").strip()
            for item in normalized
            if str(item.get("session", {}).get("key") or "").strip()
            and normalize_session_source(item.get("session", {}).get("source")) == "elapsed_reset"
        }
    )
    session_marker_labels = sorted(
        {
            format_session_marker_display(marker_key, marker_label)
            for marker_key, marker_label in session_markers
            if format_session_marker_display(marker_key, marker_label) != "-"
        }
    )
    session_marker_keys = sorted({marker_key for marker_key, _marker_label in session_markers if marker_key})
    first_dt = parse_ts(earliest_recorded_at)
    last_dt = parse_ts(latest_recorded_at)
    imported_duration_seconds = None
    avg_sample_gap_seconds = None
    if first_dt is not None and last_dt is not None:
        imported_duration_seconds = round(max(0.0, (last_dt - first_dt).total_seconds()), 1)
    if len(recorded_at_values) > 1 and imported_duration_seconds is not None:
        avg_sample_gap_seconds = round(imported_duration_seconds / (len(recorded_at_values) - 1), 1)
    device_provenance = summarize_history_device_provenance(normalized)

    return {
        "items": normalized,
        "summary": {
            "received": int(parse_stats.get("received", len(raw_items)) or 0),
            "normalized": len(normalized),
            "missing_timestamp": missing_timestamp,
            "invalid_items": invalid_items,
            "duplicate_candidates": duplicate_candidates,
            "source_modes": source_modes,
            "source_statuses": source_statuses,
            "serial_count": len(serials),
            "missing_serial_rows": missing_serial_rows,
            "firmware_count": len(firmware_versions),
            "serials": serials[:8],
            "firmware_versions": firmware_versions[:8],
            "earliest_recorded_at": earliest_recorded_at,
            "latest_recorded_at": latest_recorded_at,
            "imported_duration_seconds": imported_duration_seconds,
            "avg_sample_gap_seconds": avg_sample_gap_seconds,
            "prefixed_timestamp_rows": prefixed_timestamp_rows,
            "derived_timestamp_rows": derived_timestamp_rows,
            "timestamp_adjustment_rows": timestamp_adjustment_rows,
            "explicit_session_count": len(explicit_session_keys),
            "explicit_session_labels": explicit_session_labels[:8],
            "explicit_session_keys": explicit_session_keys[:8],
            "imported_session_rows": imported_session_rows,
            "session_marker_count": len(session_markers),
            "session_marker_labels": session_marker_labels[:8],
            "session_marker_keys": session_marker_keys[:8],
            "session_marker_rows": session_marker_rows,
            "bridge_sequence_session_count": len(bridge_sequence_session_keys),
            "bridge_sequence_session_keys": bridge_sequence_session_keys[:8],
            "bridge_sequence_session_rows": bridge_sequence_rows,
            "elapsed_reset_session_count": len(elapsed_reset_session_keys),
            "elapsed_reset_session_keys": elapsed_reset_session_keys[:8],
            "elapsed_reset_session_rows": elapsed_reset_rows,
            "device_provenance_count": len(device_provenance),
            "device_provenance": device_provenance[:8],
        },
    }


UNKNOWN_SERIAL_KEY = "__unknown__"


def history_summary_serial_key(serial: object) -> str:
    value = str(serial or "").strip()
    return value if value else UNKNOWN_SERIAL_KEY


def normalize_identity_key(value: object) -> str | None:
    text = str(value or "").strip()
    return text or None


def identity_matches_filter(identity_key: object, identity_filter: object) -> bool:
    identity_text = normalize_identity_key(identity_key)
    filter_text = normalize_identity_key(identity_filter)
    if not identity_text or not filter_text:
        return False
    if identity_text == filter_text:
        return True
    if "|batch:" in identity_text and filter_text.startswith("source-file:"):
        return identity_text.startswith(f"{filter_text}|batch:")
    return False


def build_history_identity_key(row: dict) -> str | None:
    identity_key, _display_name, _identity_source, _owner = build_device_registry_identity(
        serial=row.get("serial"),
        device_name=row.get("device_name"),
        firmware=row.get("firmware"),
        session_label=row.get("session_label"),
        import_batch_id=row.get("import_batch_id"),
        import_source_file=row.get("import_source_file"),
    )
    return identity_key


def filter_history_rows(rows: list[dict], *, serial: str | None = None, identity: str | None = None) -> list[dict]:
    serial_text = str(serial or "").strip()
    identity_text = normalize_identity_key(identity)
    if serial_text:
        return [row for row in rows if str(row.get("serial") or "").strip() == serial_text]
    if identity_text:
        return [row for row in rows if identity_matches_filter(build_history_identity_key(row), identity_text)]
    return rows


def build_serial_history_batches(payload: object) -> dict[str, dict]:
    grouped: dict[str, list[dict]] = {}
    for snapshot in normalize_history_batch(payload):
        serial = snapshot.get("device", {}).get("serial")
        key = history_summary_serial_key(serial)
        grouped.setdefault(key, []).append(snapshot)
    return {key: summarize_history_batch({"items": values}) for key, values in grouped.items()}


def persist_history_snapshots(items: list[dict], *, include_breakdown: bool = False) -> int | tuple[int, dict[str, int]]:
    inserted = 0
    inserted_by_serial: dict[str, int] = {}
    with history_connection() as conn:
        for item in items:
            if insert_snapshot(conn, item):
                inserted += 1
                serial_key = history_summary_serial_key(item.get("device", {}).get("serial"))
                inserted_by_serial[serial_key] = inserted_by_serial.get(serial_key, 0) + 1
        conn.commit()
    if inserted:
        prune_history_rows(MAX_HISTORY_ROWS)
    if include_breakdown:
        return inserted, inserted_by_serial
    return inserted


def load_history_import_summary(*, serial: str | None = None) -> dict:
    if not HISTORY_IMPORT_SUMMARY_FILE.exists():
        return synthesize_history_import_summary(serial=serial) if serial else {}
    try:
        data = json.loads(HISTORY_IMPORT_SUMMARY_FILE.read_text(encoding="utf-8"))
    except json.JSONDecodeError:
        return synthesize_history_import_summary(serial=serial) if serial else {}
    if not isinstance(data, dict):
        return synthesize_history_import_summary(serial=serial) if serial else {}
    if not serial:
        return data

    serial_key = history_summary_serial_key(serial)
    by_serial = data.get("by_serial")
    if not isinstance(by_serial, dict):
        return synthesize_history_import_summary(serial=serial)
    scoped = by_serial.get(serial_key)
    if not isinstance(scoped, dict):
        return synthesize_history_import_summary(serial=serial)
    shared = {
        key: value
        for key, value in data.items()
        if key not in {"by_serial"}
    }
    shared.update(scoped)
    shared["serial_filter"] = str(serial).strip()
    return shared


def synthesize_history_import_summary(*, serial: str | None = None, identity: str | None = None, limit: int = 5000) -> dict:
    rows = [
        row
        for row in query_history_rows_asc(limit=limit, serial=serial, identity=identity)
        if classify_source_mode(row.get("source_mode")) == "history_import"
    ]
    if not rows:
        return {}

    batch = summarize_history_batch({"items": rows})
    summary = dict(batch["summary"])
    latest_row = rows[-1]

    def latest_non_empty(field: str) -> str | None:
        for row in reversed(rows):
            value = str(row.get(field) or "").strip()
            if value:
                return value
        return None

    summary["inserted"] = len(rows)
    summary["duplicates_ignored"] = 0
    summary["reconstructed"] = True
    summary["source_kind"] = latest_non_empty("import_source_kind") or "history_db_fallback"
    summary["source_name"] = latest_non_empty("import_source_name") or "历史库回填"
    summary["source_file"] = latest_non_empty("import_source_file")
    summary["batch_id"] = latest_non_empty("import_batch_id")
    summary["captured_at"] = latest_non_empty("import_captured_at")
    summary["stored_at"] = latest_row.get("recorded_at") or summary.get("latest_recorded_at")
    if serial:
        summary["serial_filter"] = str(serial).strip()
    if identity:
        summary["identity_filter"] = str(identity).strip()
    return summary


def load_scoped_history_import_summary(*, serial: str | None = None, identity: str | None = None) -> dict:
    if serial:
        return load_history_import_summary(serial=serial)
    if identity:
        return synthesize_history_import_summary(identity=identity)
    return load_history_import_summary()


def persist_history_import_summary(summary: dict) -> dict:
    payload = dict(summary)
    payload["stored_at"] = iso_now()
    write_json(HISTORY_IMPORT_SUMMARY_FILE, payload)
    return payload


def extract_history_import_metadata(payload: object) -> dict:
    if not isinstance(payload, dict):
        return {}
    source = payload.get("source") if isinstance(payload.get("source"), dict) else {}
    metadata: dict[str, object] = {}
    for key in ("batch_id", "captured_at", "source_kind", "source_name", "source_file"):
        value = str(payload.get(key) or "").strip()
        if value:
            metadata[key] = value
    source_kind = str(source.get("kind") or "").strip()
    if source_kind:
        metadata["source_kind"] = source_kind
    source_name = str(source.get("name") or source.get("label") or "").strip()
    if source_name:
        metadata["source_name"] = source_name
    source_file = str(source.get("file") or source.get("path") or "").strip()
    if source_file:
        metadata["source_file"] = source_file
    return metadata


def build_history_import_file_metadata(path: Path) -> dict:
    stat = path.stat()
    return {
        "source_kind": "history_file",
        "source_name": path.name,
        "source_file": str(path),
        "source_file_size_bytes": stat.st_size,
        "source_file_mtime": datetime.fromtimestamp(stat.st_mtime, tz=timezone.utc).astimezone().isoformat(timespec="seconds"),
    }


def format_history_import_source(summary: dict) -> str:
    source_name = str(summary.get("source_name") or "").strip()
    source_kind = str(summary.get("source_kind") or "").strip()
    source_file = str(summary.get("source_file") or "").strip()
    batch_id = str(summary.get("batch_id") or "").strip()
    captured_at = str(summary.get("captured_at") or "").strip()
    reconstructed = bool(summary.get("reconstructed"))

    parts: list[str] = []
    if source_name:
        parts.append(source_name)
    elif source_kind == "history_api":
        parts.append("API /api/ingest/history")
    elif source_kind == "history_file" and source_file:
        parts.append(Path(source_file).name)
    elif source_kind:
        parts.append(source_kind)

    if source_file and source_kind not in {"history_file", "history_db_fallback"}:
        parts.append(f"文件 {Path(source_file).name}")
    if batch_id:
        parts.append(f"批次 {batch_id}")
    if captured_at:
        parts.append(f"采集 {captured_at}")
    if reconstructed and "历史库回填" not in parts:
        parts.append("历史库回填")
    return " / ".join(parts)


def attach_device_import_provenance(item: dict, summary: dict | None) -> None:
    if not isinstance(summary, dict) or not summary:
        return
    item["latest_import_batch_id"] = summary.get("batch_id")
    item["latest_import_captured_at"] = summary.get("captured_at")
    item["latest_import_source_name"] = summary.get("source_name")
    item["latest_import_source_kind"] = summary.get("source_kind")
    item["latest_import_source_file"] = summary.get("source_file")
    item["latest_import_stored_at"] = summary.get("stored_at")
    item["latest_import_inserted"] = summary.get("inserted")
    item["latest_import_session_count"] = summarize_history_session_count(summary)
    item["latest_import_missing_serial_rows"] = summary.get("missing_serial_rows")
    item["latest_import_reconstructed"] = bool(summary.get("reconstructed"))


def ingest_history_payload(payload: object, *, context: dict | None = None) -> dict:
    batch = summarize_history_batch(payload)
    items = batch["items"]
    inserted, inserted_by_serial = persist_history_snapshots(items, include_breakdown=True)
    serial_batches = build_serial_history_batches(payload)
    metadata = extract_history_import_metadata(payload)
    if context:
        metadata.update({key: value for key, value in context.items() if value is not None and value != ""})
    summary = {
        **batch["summary"],
        "inserted": inserted,
        "duplicates_ignored": max(len(items) - inserted, 0),
    }
    summary["by_serial"] = {}
    for serial_key, serial_batch in serial_batches.items():
        serial_summary = {**serial_batch["summary"], **metadata}
        serial_inserted = inserted_by_serial.get(serial_key, 0)
        serial_summary["inserted"] = serial_inserted
        serial_summary["duplicates_ignored"] = max(serial_summary.get("normalized", 0) - serial_inserted, 0)
        serial_summary["serial"] = None if serial_key == UNKNOWN_SERIAL_KEY else serial_key
        summary["by_serial"][serial_key] = serial_summary
    summary.update(metadata)
    return persist_history_import_summary(summary)


def history_import_file_signature(path: Path | None = None) -> tuple | None:
    path = path or HISTORY_IMPORT_FILE
    if not path.exists():
        return None
    stat = path.stat()
    return (str(path.resolve()), stat.st_size, stat.st_mtime_ns)


def maybe_ingest_history_file(path: Path | None = None) -> dict:
    global LAST_HISTORY_IMPORT_FILE_SIGNATURE

    path = path or HISTORY_IMPORT_FILE
    signature = history_import_file_signature(path)
    if signature is None:
        LAST_HISTORY_IMPORT_FILE_SIGNATURE = None
        return {}
    if signature == LAST_HISTORY_IMPORT_FILE_SIGNATURE:
        return {}

    file_metadata = build_history_import_file_metadata(path)

    try:
        payload = parse_history_import_text(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError:
        summary = persist_history_import_summary(
            {
                "received": 0,
                "normalized": 0,
                "missing_timestamp": 0,
                "invalid_items": 1,
                "duplicate_candidates": 0,
                "inserted": 0,
                "duplicates_ignored": 0,
                "source_modes": [],
                "source_statuses": [],
                "serial_count": 0,
                "firmware_count": 0,
                "serials": [],
                "firmware_versions": [],
                "earliest_recorded_at": None,
                "latest_recorded_at": None,
                "imported_duration_seconds": None,
                "avg_sample_gap_seconds": None,
                "prefixed_timestamp_rows": 0,
                "derived_timestamp_rows": 0,
                "timestamp_adjustment_rows": 0,
                "explicit_session_count": 0,
                "explicit_session_labels": [],
                "explicit_session_keys": [],
                "imported_session_rows": 0,
                "session_marker_count": 0,
                "session_marker_labels": [],
                "session_marker_keys": [],
                "session_marker_rows": 0,
                "source_file_error": "invalid_json",
                **file_metadata,
            }
        )
        LAST_HISTORY_IMPORT_FILE_SIGNATURE = signature
        return summary

    summary = ingest_history_payload(payload, context=file_metadata)
    summary = persist_history_import_summary(summary)
    LAST_HISTORY_IMPORT_FILE_SIGNATURE = signature
    return summary


def query_recent_history(limit: int = 120, *, serial: str | None = None, identity: str | None = None) -> list[dict]:
    safe_limit = max(1, min(limit, 20000))
    with history_connection() as conn:
        rows = conn.execute(
            """
            SELECT recorded_at, source_mode, source_status, timestamp_source, timestamp_adjusted,
                   import_batch_id, import_captured_at, import_source_kind, import_source_name, import_source_file,
                   session_key, session_label, session_source, serial, device_name, firmware, power_w, cadence_rpm,
                   torque_nm, speed_kph, battery_pct, temperature_c, zero_offset_counts, crank_revs, packet_age_ms
            FROM snapshots
            ORDER BY id DESC
            """,
        ).fetchall()
    filtered = filter_history_rows([dict(row) for row in rows], serial=serial, identity=identity)
    return filtered[:safe_limit]


def query_history_rows_asc(limit: int = 5000, *, serial: str | None = None, identity: str | None = None) -> list[dict]:
    safe_limit = max(1, min(limit, 20000))
    with history_connection() as conn:
        rows = conn.execute(
            """
            SELECT recorded_at, source_mode, source_status, timestamp_source, timestamp_adjusted,
                   import_batch_id, import_captured_at, import_source_kind, import_source_name, import_source_file,
                   session_key, session_label, session_source, serial, device_name, firmware, power_w, cadence_rpm,
                   torque_nm, speed_kph, battery_pct, temperature_c, zero_offset_counts, crank_revs, packet_age_ms
            FROM snapshots
            ORDER BY id ASC
            """,
        ).fetchall()
    filtered = filter_history_rows([dict(row) for row in rows], serial=serial, identity=identity)
    return filtered[:safe_limit]


def history_summary(*, serial: str | None = None, identity: str | None = None) -> dict:
    rows = query_history_rows_asc(limit=MAX_HISTORY_ROWS, serial=serial, identity=identity)
    power_values = [value for row in rows if (value := to_float(row.get("power_w"))) is not None]
    latest_timestamp = rows[-1].get("recorded_at") if rows else None
    return {
        "total_rows": len(rows),
        "latest_timestamp": latest_timestamp,
        "avg_power_w": round(sum(power_values) / len(power_values), 1) if power_values else None,
        "peak_power_w": max(power_values) if power_values else None,
    }


def prune_history_rows(max_rows: int) -> None:
    with history_connection() as conn:
        conn.execute(
            """
            DELETE FROM snapshots
            WHERE id NOT IN (
                SELECT id
                FROM snapshots
                ORDER BY id DESC
                LIMIT ?
            )
            """,
            (max_rows,),
        )
        conn.commit()


def is_active_sample(power_w: float | None, cadence_rpm: float | None) -> bool:
    return float(power_w or 0.0) >= ACTIVE_POWER_THRESHOLD_W or float(cadence_rpm or 0.0) >= ACTIVE_CADENCE_THRESHOLD_RPM


def is_active_snapshot(row: dict) -> bool:
    return is_active_sample(to_float(row.get("power_w")), to_float(row.get("cadence_rpm")))


def has_explicit_session_metadata(row: dict | None) -> bool:
    if not row:
        return False
    return bool(str(row.get("session_key") or "").strip() or str(row.get("session_label") or "").strip())


def is_bridge_inferred_session_source(value: object) -> bool:
    return normalize_session_source(value) in {"bridge_sequence", "elapsed_reset"}


def history_import_identity_token(row: dict | None) -> str | None:
    if not row or classify_source_mode(row.get("source_mode")) != "history_import":
        return None
    source_files = row.get("import_source_files")
    if isinstance(source_files, set) and len(source_files) == 1:
        source_file = str(next(iter(source_files)) or "").strip()
    else:
        source_file = str(row.get("import_source_file") or "").strip()
    batch_ids = row.get("import_batch_ids")
    if isinstance(batch_ids, set) and len(batch_ids) == 1:
        batch_id = str(next(iter(batch_ids)) or "").strip()
    else:
        batch_id = str(row.get("import_batch_id") or "").strip()
    if source_file:
        if batch_id:
            return f"file:{source_file.casefold()}|batch:{batch_id.casefold()}"
        return f"file:{source_file.casefold()}"
    if batch_id:
        return f"batch:{batch_id.casefold()}"
    return None


def detect_session_break(
    current: dict | None,
    row: dict,
    current_dt: datetime,
    previous_dt: datetime | None,
    previous_revs: int | None,
    gap_seconds: int,
) -> str | None:
    if current is None or previous_dt is None:
        return None
    current_serial = str(current.get("serial") or "").strip()
    row_serial = str(row.get("serial") or "").strip()
    current_name = str(current.get("device_name") or "").strip()
    row_name = str(row.get("device_name") or "").strip()
    if (current_dt - previous_dt).total_seconds() > gap_seconds:
        return "gap_timeout"
    row_revs = to_int(row.get("crank_revs"))
    if previous_revs is not None and row_revs is not None and row_revs < previous_revs - 10:
        return "crank_reset"
    if current_serial and row_serial and row_serial != current_serial:
        return "serial_change"
    if not current_serial and not row_serial and current_name and row_name and row_name != current_name:
        return "device_name_change"
    current_import_identity = history_import_identity_token(current)
    row_import_identity = history_import_identity_token(row)
    if current_import_identity and row_import_identity and current_import_identity != row_import_identity:
        return "import_source_change"
    current_has_session = has_explicit_session_metadata(current)
    row_has_session = has_explicit_session_metadata(row)
    if current_has_session != row_has_session:
        return "session_marker_boundary"
    if current.get("session_key") and row.get("session_key") and row["session_key"] != current["session_key"]:
        return "session_marker_change"
    if (
        current_has_session
        and row_has_session
        and str(row.get("session_label") or "").strip() != str(current.get("session_label") or "").strip()
    ):
        return "session_label_change"
    if current.get("firmware") and row.get("firmware") and row["firmware"] != current["firmware"]:
        return "firmware_change"
    if current.get("source_mode") and row.get("source_mode") and row["source_mode"] != current["source_mode"]:
        return "source_change"
    return None


def build_session_status(session: dict) -> tuple[str, list[str]]:
    issues: list[str] = []
    if session["packet_age_max_ms"] is not None and session["packet_age_max_ms"] > HIGH_PACKET_AGE_THRESHOLD_MS:
        issues.append(f"链路延迟峰值 {session['packet_age_max_ms']:.0f} ms")
    if session["battery_end_pct"] is not None and session["battery_end_pct"] < LOW_BATTERY_THRESHOLD_PCT:
        issues.append(f"结束电量 {session['battery_end_pct']:.0f}%")
    if session["temperature_peak_c"] is not None and session["temperature_peak_c"] > HIGH_TEMPERATURE_THRESHOLD_C:
        issues.append(f"温度峰值 {session['temperature_peak_c']:.1f}°C")
    if session["active_ratio_pct"] < 55:
        issues.append(f"活跃样本占比 {session['active_ratio_pct']:.1f}%")

    if any(key in issue for issue in issues for key in ("链路延迟峰值", "结束电量", "温度峰值")):
        return "bad", issues
    if issues:
        return "warn", issues
    return "good", issues


def finalize_session(session: dict, end_reason: str) -> dict:
    duration_seconds = max(0.0, session["duration_seconds"])
    snapshot_count = max(1, session["snapshot_count"])
    active_ratio_pct = round((session["active_samples"] / snapshot_count) * 100.0, 1)
    imported_ratio_pct = round((session["imported_samples"] / snapshot_count) * 100.0, 1)
    realtime_ratio_pct = round((session["realtime_samples"] / snapshot_count) * 100.0, 1)
    raw_timestamp_ratio_pct = round((session["prefixed_timestamp_samples"] / snapshot_count) * 100.0, 1)
    session_marker_ratio_pct = round((session["session_marker_samples"] / snapshot_count) * 100.0, 1)
    packet_age_avg_ms = round(session["sum_packet_age"] / session["packet_age_samples"], 1) if session["packet_age_samples"] else None
    battery_delta_pct = None
    if session["battery_start_pct"] is not None and session["battery_end_pct"] is not None:
        battery_delta_pct = round(session["battery_end_pct"] - session["battery_start_pct"], 1)
    temperature_span_c = None
    if session["temperature_start_c"] is not None and session["temperature_peak_c"] is not None:
        temperature_span_c = round(session["temperature_peak_c"] - session["temperature_start_c"], 1)

    result = {
        "title": f"{session.get('device_name') or session.get('serial') or 'Power Meter'} 会话",
        "start_at": session["start_at"],
        "end_at": session["end_at"],
        "serial": session.get("serial"),
        "device_name": session.get("device_name"),
        "firmware": session.get("firmware"),
        "source_mode": session.get("source_mode"),
        "source_status": session.get("source_status"),
        "import_batch_count": len(session["import_batch_ids"]),
        "import_batch_ids": " | ".join(sorted(session["import_batch_ids"])[:4]),
        "import_source_kinds": " | ".join(sorted(session["import_source_kinds"])[:4]),
        "import_source_names": " | ".join(sorted(session["import_source_names"])[:4]),
        "import_source_files": " | ".join(sorted(session["import_source_files"])[:4]),
        "latest_import_captured_at": session.get("latest_import_captured_at"),
        "session_key": session.get("session_key"),
        "session_label": session.get("session_label"),
        "session_source": session.get("session_source"),
        "snapshot_count": snapshot_count,
        "active_samples": session["active_samples"],
        "idle_samples": session["idle_samples"],
        "active_ratio_pct": active_ratio_pct,
        "imported_samples": session["imported_samples"],
        "realtime_samples": session["realtime_samples"],
        "unknown_source_samples": session["unknown_source_samples"],
        "imported_ratio_pct": imported_ratio_pct,
        "realtime_ratio_pct": realtime_ratio_pct,
        "duration_seconds": round(duration_seconds, 1),
        "duration_minutes": round(duration_seconds / 60.0, 1),
        "distance_km": round(session["distance_km"], 2),
        "work_kj": round(session["work_j"] / 1000.0, 2),
        "avg_power_w": round(session["sum_power"] / snapshot_count, 1),
        "avg_active_power_w": round(session["sum_active_power"] / max(1, session["active_samples"]), 1),
        "np_w": round(((session["sum_power4"] / snapshot_count) ** 0.25) if session["sum_power4"] > 0 else session["sum_power"] / snapshot_count, 1),
        "peak_power_w": round(session["peak_power_w"], 1),
        "avg_cadence_rpm": round(session["sum_cadence"] / snapshot_count, 1),
        "peak_cadence_rpm": round(session["peak_cadence_rpm"], 1),
        "packet_age_avg_ms": packet_age_avg_ms,
        "packet_age_max_ms": session["packet_age_max_ms"],
        "battery_start_pct": session["battery_start_pct"],
        "battery_end_pct": session["battery_end_pct"],
        "battery_delta_pct": battery_delta_pct,
        "temperature_span_c": temperature_span_c,
        "temperature_peak_c": session["temperature_peak_c"],
        "prefixed_timestamp_samples": session["prefixed_timestamp_samples"],
        "raw_timestamp_ratio_pct": raw_timestamp_ratio_pct,
        "derived_timestamp_samples": session["derived_timestamp_samples"],
        "timestamp_adjustment_samples": session["timestamp_adjustment_samples"],
        "session_marker_samples": session["session_marker_samples"],
        "session_marker_ratio_pct": session_marker_ratio_pct,
        "ended_by": end_reason,
    }
    status, issues = build_session_status(result)
    identity_confidence, identity_summary = summarize_session_identity(result)
    result["status"] = status
    result["issues"] = issues
    result["issues_text"] = "；".join(issues) if issues else "状态稳定"
    result["session_identity_confidence"] = identity_confidence
    result["session_identity_summary"] = identity_summary
    result["timestamp_quality"] = (
        "derived"
        if result["derived_timestamp_samples"] or result["timestamp_adjustment_samples"]
        else "prefixed"
        if result["prefixed_timestamp_samples"]
        else "unknown"
    )
    return result


def summarize_session_identity(session: dict) -> tuple[str, str]:
    snapshot_count = max(1, int(session.get("snapshot_count", 0) or 0))
    marker_samples = int(session.get("session_marker_samples", 0) or 0)
    prefixed_samples = int(session.get("prefixed_timestamp_samples", 0) or 0)
    derived_samples = int(session.get("derived_timestamp_samples", 0) or 0)
    adjusted_samples = int(session.get("timestamp_adjustment_samples", 0) or 0)
    session_source = normalize_session_source(session.get("session_source"))
    has_markers = bool(session.get("session_key") or session.get("session_label") or marker_samples)
    has_explicit_markers = has_markers and not is_bridge_inferred_session_source(session_source)
    inferred_text = "Elapsed 回绕切分" if session_source == "elapsed_reset" else "桥接推断会话"
    if has_explicit_markers and derived_samples == 0 and adjusted_samples == 0:
        return "good", f"显式标记 {marker_samples}/{snapshot_count} / 原始时间戳 {prefixed_samples}"
    if has_explicit_markers:
        return "warn", f"显式标记 {marker_samples}/{snapshot_count} / 原始时间戳 {prefixed_samples} / 推导时间戳 {derived_samples} / 校正 {adjusted_samples}"
    if derived_samples or adjusted_samples:
        return "bad", f"{inferred_text} / 推导时间戳 {derived_samples} / 校正 {adjusted_samples}"
    return "warn", f"{inferred_text} / 原始时间戳 {prefixed_samples} / 无显式固件标记"


def start_session(row: dict) -> dict:
    dt = parse_ts(row.get("recorded_at")) or datetime.now().astimezone()
    power_w = to_float(row.get("power_w")) or 0.0
    cadence_rpm = to_float(row.get("cadence_rpm")) or 0.0
    speed_kph = to_float(row.get("speed_kph")) or 0.0
    packet_age = to_float(row.get("packet_age_ms"))
    battery = to_float(row.get("battery_pct"))
    temperature = to_float(row.get("temperature_c"))
    active = is_active_snapshot(row)
    source_kind = classify_source_mode(row.get("source_mode"))
    return {
        "start_at": row.get("recorded_at"),
        "end_at": row.get("recorded_at"),
        "serial": row.get("serial"),
        "device_name": row.get("device_name"),
        "firmware": row.get("firmware"),
        "source_mode": row.get("source_mode"),
        "source_status": row.get("source_status"),
        "import_batch_ids": {str(row.get("import_batch_id") or "").strip()} if str(row.get("import_batch_id") or "").strip() else set(),
        "import_source_kinds": {str(row.get("import_source_kind") or "").strip()} if str(row.get("import_source_kind") or "").strip() else set(),
        "import_source_names": {str(row.get("import_source_name") or "").strip()} if str(row.get("import_source_name") or "").strip() else set(),
        "import_source_files": {str(row.get("import_source_file") or "").strip()} if str(row.get("import_source_file") or "").strip() else set(),
        "latest_import_captured_at": row.get("import_captured_at"),
        "session_key": row.get("session_key"),
        "session_label": row.get("session_label"),
        "session_source": row.get("session_source"),
        "snapshot_count": 1,
        "active_samples": 1 if active else 0,
        "idle_samples": 0 if active else 1,
        "imported_samples": 1 if source_kind == "history_import" else 0,
        "realtime_samples": 1 if source_kind == "realtime" else 0,
        "unknown_source_samples": 1 if source_kind not in {"history_import", "realtime"} else 0,
        "sum_power": power_w,
        "sum_active_power": power_w if active else 0.0,
        "sum_power4": power_w**4,
        "sum_cadence": cadence_rpm,
        "peak_power_w": power_w,
        "peak_cadence_rpm": cadence_rpm,
        "sum_packet_age": packet_age or 0.0,
        "packet_age_samples": 1 if packet_age is not None else 0,
        "packet_age_max_ms": packet_age,
        "distance_km": 0.0,
        "work_j": 0.0,
        "duration_seconds": 0.0,
        "battery_start_pct": battery,
        "battery_end_pct": battery,
        "temperature_start_c": temperature,
        "temperature_peak_c": temperature,
        "prefixed_timestamp_samples": 1 if is_raw_timestamp_source(row.get("timestamp_source")) else 0,
        "derived_timestamp_samples": 1 if is_derived_timestamp_source(row.get("timestamp_source")) else 0,
        "timestamp_adjustment_samples": 1 if to_int(row.get("timestamp_adjusted")) else 0,
        "session_marker_samples": 1 if has_explicit_session_metadata(row) else 0,
        "last_dt": dt,
        "last_speed_kph": speed_kph,
    }


def update_session(session: dict, row: dict) -> None:
    dt = parse_ts(row.get("recorded_at")) or session["last_dt"]
    delta_seconds = max(0.0, (dt - session["last_dt"]).total_seconds())
    power_w = to_float(row.get("power_w")) or 0.0
    cadence_rpm = to_float(row.get("cadence_rpm")) or 0.0
    speed_kph = to_float(row.get("speed_kph")) or 0.0
    packet_age = to_float(row.get("packet_age_ms"))
    battery = to_float(row.get("battery_pct"))
    temperature = to_float(row.get("temperature_c"))
    active = is_active_snapshot(row)
    source_kind = classify_source_mode(row.get("source_mode"))

    session["snapshot_count"] += 1
    session["active_samples"] += 1 if active else 0
    session["idle_samples"] += 0 if active else 1
    if source_kind == "history_import":
        session["imported_samples"] += 1
    elif source_kind == "realtime":
        session["realtime_samples"] += 1
    else:
        session["unknown_source_samples"] += 1
    session["sum_power"] += power_w
    session["sum_active_power"] += power_w if active else 0.0
    session["sum_power4"] += power_w**4
    session["sum_cadence"] += cadence_rpm
    session["peak_power_w"] = max(session["peak_power_w"], power_w)
    session["peak_cadence_rpm"] = max(session["peak_cadence_rpm"], cadence_rpm)
    if packet_age is not None:
        session["sum_packet_age"] += packet_age
        session["packet_age_samples"] += 1
        session["packet_age_max_ms"] = max(session["packet_age_max_ms"] or packet_age, packet_age)
    session["distance_km"] += max(speed_kph, session["last_speed_kph"]) * (delta_seconds / 3600.0)
    session["work_j"] += power_w * delta_seconds
    session["duration_seconds"] += delta_seconds
    session["end_at"] = row.get("recorded_at")
    session["battery_end_pct"] = battery if battery is not None else session["battery_end_pct"]
    if temperature is not None:
        session["temperature_peak_c"] = max(session["temperature_peak_c"] or temperature, temperature)
    timestamp_source = row.get("timestamp_source")
    if is_raw_timestamp_source(timestamp_source):
        session["prefixed_timestamp_samples"] += 1
    elif is_derived_timestamp_source(timestamp_source):
        session["derived_timestamp_samples"] += 1
    if to_int(row.get("timestamp_adjusted")):
        session["timestamp_adjustment_samples"] += 1
    if has_explicit_session_metadata(row):
        session["session_marker_samples"] += 1
    if row.get("session_source"):
        session["session_source"] = row.get("session_source")
    if row.get("import_batch_id"):
        session["import_batch_ids"].add(str(row.get("import_batch_id")).strip())
    if row.get("import_source_kind"):
        session["import_source_kinds"].add(str(row.get("import_source_kind")).strip())
    if row.get("import_source_name"):
        session["import_source_names"].add(str(row.get("import_source_name")).strip())
    if row.get("import_source_file"):
        session["import_source_files"].add(str(row.get("import_source_file")).strip())
    if row.get("import_captured_at"):
        session["latest_import_captured_at"] = row.get("import_captured_at")
    session["last_dt"] = dt
    session["last_speed_kph"] = speed_kph


def collect_history_sessions(
    limit: int = 5000,
    gap_seconds: int = SESSION_GAP_SECONDS,
    *,
    serial: str | None = None,
    identity: str | None = None,
) -> list[dict]:
    rows = query_history_rows_asc(limit=limit, serial=serial, identity=identity)
    sessions: list[dict] = []
    current: dict | None = None
    previous_dt: datetime | None = None
    previous_revs: int | None = None

    for row in rows:
        current_dt = parse_ts(row.get("recorded_at"))
        if current_dt is None:
            continue
        reason = detect_session_break(current, row, current_dt, previous_dt, previous_revs, gap_seconds)
        if reason and current is not None:
            sessions.append(finalize_session(current, reason))
            current = None
        if current is None:
            current = start_session(row)
        else:
            update_session(current, row)
        previous_dt = current_dt
        previous_revs = to_int(row.get("crank_revs"))

    if current is not None:
        sessions.append(finalize_session(current, "end_of_range"))
    return sessions


def build_history_sessions(
    limit: int = 5000,
    gap_seconds: int = SESSION_GAP_SECONDS,
    recent_limit: int = 12,
    *,
    serial: str | None = None,
    identity: str | None = None,
) -> dict:
    sessions = collect_history_sessions(limit=limit, gap_seconds=gap_seconds, serial=serial, identity=identity)
    items = list(reversed(sessions))
    explicit_sessions = sum(1 for item in items if item.get("session_key") and not is_bridge_inferred_session_source(item.get("session_source")))
    session_marker_sessions = sum(
        1
        for item in items
        if has_explicit_session_metadata(item) and not is_bridge_inferred_session_source(item.get("session_source"))
    )
    return {
        "summary": {
            "total_sessions": len(items),
            "explicit_sessions": explicit_sessions,
            "session_marker_sessions": session_marker_sessions,
            "inferred_sessions": sum(
                1 for item in items if is_bridge_inferred_session_source(item.get("session_source")) or (not item.get("session_key") and not item.get("session_label"))
            ),
            "elapsed_reset_sessions": sum(1 for item in items if normalize_session_source(item.get("session_source")) == "elapsed_reset"),
            "derived_timestamp_sessions": sum(1 for item in items if item.get("derived_timestamp_samples") or item.get("timestamp_adjustment_samples")),
            "total_distance_km": round(sum(item["distance_km"] for item in items), 1),
            "total_work_kj": round(sum(item["work_kj"] for item in items), 1),
            "needs_attention": sum(1 for item in items if item["status"] in {"warn", "bad"}),
            "latest_status": items[0]["status"] if items else "pending",
        },
        "items": items[:recent_limit],
    }


def build_device_registry_identity(
    *,
    serial: object,
    device_name: object,
    firmware: object,
    session_label: object,
    import_batch_id: object = None,
    import_source_file: object = None,
) -> tuple[str | None, str | None, str, str | None]:
    serial_text = str(serial or "").strip()
    device_name_text = str(device_name or "").strip()
    firmware_text = str(firmware or "").strip()
    session_label_text = str(session_label or "").strip()
    import_batch_id_text = str(import_batch_id or "").strip()
    import_source_file_text = str(import_source_file or "").strip()

    if serial_text:
        return serial_text, serial_text, "serial", device_name_text or "Archived Device"
    if import_source_file_text:
        display_name = session_label_text or Path(import_source_file_text).stem or "Archived Device"
        if import_batch_id_text:
            return (
                f"source-file:{import_source_file_text.casefold()}|batch:{import_batch_id_text.casefold()}",
                display_name,
                "import_source_file+batch_id",
                "Archived Device",
            )
        return f"source-file:{import_source_file_text.casefold()}", display_name, "import_source_file", "Archived Device"
    if import_batch_id_text:
        display_name = session_label_text or import_batch_id_text or firmware_text or "Archived Device"
        return f"batch:{import_batch_id_text.casefold()}", display_name, "import_batch_id", "Archived Device"
    if device_name_text:
        return f"name:{device_name_text.casefold()}", device_name_text, "device_name", device_name_text
    if session_label_text:
        suffix = f"|fw:{firmware_text.casefold()}" if firmware_text else ""
        return f"session:{session_label_text.casefold()}{suffix}", session_label_text, "session_label", "Archived Device"
    if firmware_text:
        return f"firmware:{firmware_text.casefold()}", firmware_text, "firmware", "Archived Device"
    return None, None, "unknown", "Archived Device"


def attach_device_attention_summary(item: dict) -> None:
    flags: list[str] = []
    imported_rows = int(item.get("imported_rows", 0) or 0)
    realtime_rows = int(item.get("realtime_rows", 0) or 0)
    if imported_rows and item.get("serial_missing"):
        flags.append("导入历史缺少序列号")
    if imported_rows and not int(item.get("tagged_history_rows", 0) or 0):
        flags.append("导入历史缺少固件会话标记")
    if imported_rows and not realtime_rows:
        flags.append("仅有历史导入，缺少实时链路")

    timestamp_quality = str(item.get("timestamp_quality") or "").lower()
    if imported_rows and timestamp_quality == "bad":
        flags.append("导入时间戳完全依赖推导")
    elif imported_rows and timestamp_quality == "warn":
        flags.append("导入时间戳含推导或校正")

    latest_session_status = str(item.get("latest_session_status") or "").lower()
    latest_session_issues = str(item.get("latest_session_issues") or "").strip()
    if latest_session_status in {"warn", "bad"} and latest_session_issues and latest_session_issues != "状态稳定":
        flags.append(f"最近会话 {latest_session_issues}")

    packet_age_max_ms = to_float(item.get("packet_age_max_ms"))
    if realtime_rows and packet_age_max_ms is not None and packet_age_max_ms > HIGH_PACKET_AGE_THRESHOLD_MS:
        flags.append(f"链路包龄峰值 {packet_age_max_ms:.0f} ms")

    battery_floor_pct = to_float(item.get("battery_floor_pct"))
    if battery_floor_pct is not None and battery_floor_pct < LOW_BATTERY_THRESHOLD_PCT:
        flags.append(f"最低电量 {battery_floor_pct:.0f}%")

    temperature_peak_c = to_float(item.get("temperature_peak_c"))
    if temperature_peak_c is not None and temperature_peak_c > HIGH_TEMPERATURE_THRESHOLD_C:
        flags.append(f"温度峰值 {temperature_peak_c:.1f}°C")

    deduped_flags = list(dict.fromkeys(flag for flag in flags if flag))
    item["attention_flags"] = deduped_flags
    if deduped_flags:
        summary = " / ".join(deduped_flags[:3])
        if len(deduped_flags) > 3:
            summary = f"{summary} / +{len(deduped_flags) - 3}"
        item["attention_summary"] = summary
    else:
        item["attention_summary"] = "状态稳定"


def build_device_history_registry(limit: int = 5000, recent_limit: int = 24, *, identity: str | None = None) -> dict:
    rows = query_history_rows_asc(limit=limit, identity=identity)
    sessions = collect_history_sessions(limit=limit, identity=identity)
    devices: dict[str, dict] = {}

    for row in rows:
        identity_key, display_name, identity_source, owner = build_device_registry_identity(
            serial=row.get("serial"),
            device_name=row.get("device_name"),
            firmware=row.get("firmware"),
            session_label=row.get("session_label"),
            import_batch_id=row.get("import_batch_id"),
            import_source_file=row.get("import_source_file"),
        )
        if not identity_key or not display_name:
            continue
        item = devices.setdefault(
            identity_key,
            {
                "identity_key": identity_key,
                "name": display_name,
                "owner": owner,
                "firmware": row.get("firmware"),
                "status": "good",
                "last_seen": row.get("recorded_at"),
                "first_seen": row.get("recorded_at"),
                "latest_recorded_at": row.get("recorded_at"),
                "latest_source_mode": row.get("source_mode"),
                "latest_source_status": row.get("source_status"),
                "identity_source": identity_source,
                "serial": row.get("serial"),
                "serial_missing": not bool(str(row.get("serial") or "").strip()),
                "history_rows": 0,
                "realtime_rows": 0,
                "imported_rows": 0,
                "demo_rows": 0,
                "session_count": 0,
                "explicit_session_count": 0,
                "session_marker_session_count": 0,
                "tagged_history_rows": 0,
                "total_distance_km": 0.0,
                "total_work_kj": 0.0,
                "battery_pct": to_float(row.get("battery_pct")),
                "battery_floor_pct": to_float(row.get("battery_pct")),
                "temperature_c": to_float(row.get("temperature_c")),
                "temperature_peak_c": to_float(row.get("temperature_c")),
                "packet_age_avg_ms": 0.0,
                "packet_age_max_ms": None,
                "prefixed_timestamp_rows": 0,
                "derived_timestamp_rows": 0,
                "timestamp_adjustment_rows": 0,
                "_packet_age_sum": 0.0,
                "_packet_age_count": 0,
            },
        )
        item["history_rows"] += 1
        source_kind = classify_source_mode(row.get("source_mode"))
        if source_kind == "realtime":
            item["realtime_rows"] += 1
        elif source_kind == "history_import":
            item["imported_rows"] += 1
        elif source_kind == "demo":
            item["demo_rows"] += 1
        if has_explicit_session_metadata(row):
            item["tagged_history_rows"] += 1
        item["last_seen"] = row.get("recorded_at") or item["last_seen"]
        item["latest_recorded_at"] = row.get("recorded_at") or item["latest_recorded_at"]
        item["latest_source_mode"] = row.get("source_mode") or item["latest_source_mode"]
        item["latest_source_status"] = row.get("source_status") or item["latest_source_status"]
        if row.get("serial"):
            item["serial"] = row.get("serial")
            item["serial_missing"] = False
        if row.get("device_name"):
            item["owner"] = row.get("device_name")
            if item.get("identity_source") != "serial":
                item["name"] = row.get("device_name")
        if row.get("firmware"):
            item["firmware"] = row.get("firmware")
        battery = to_float(row.get("battery_pct"))
        if battery is not None:
            item["battery_pct"] = battery
            item["battery_floor_pct"] = battery if item["battery_floor_pct"] is None else min(item["battery_floor_pct"], battery)
        temperature = to_float(row.get("temperature_c"))
        if temperature is not None:
            item["temperature_c"] = temperature
            item["temperature_peak_c"] = temperature if item["temperature_peak_c"] is None else max(item["temperature_peak_c"], temperature)
        packet_age = to_float(row.get("packet_age_ms"))
        if packet_age is not None:
            item["_packet_age_sum"] += packet_age
            item["_packet_age_count"] += 1
            item["packet_age_max_ms"] = packet_age if item["packet_age_max_ms"] is None else max(item["packet_age_max_ms"], packet_age)
        timestamp_source = row.get("timestamp_source")
        if is_raw_timestamp_source(timestamp_source):
            item["prefixed_timestamp_rows"] += 1
        elif is_derived_timestamp_source(timestamp_source):
            item["derived_timestamp_rows"] += 1
        if to_int(row.get("timestamp_adjusted")):
            item["timestamp_adjustment_rows"] += 1

    for session in sessions:
        identity_key, _, _, _ = build_device_registry_identity(
            serial=session.get("serial"),
            device_name=session.get("device_name"),
            firmware=session.get("firmware"),
            session_label=session.get("session_label"),
            import_batch_id=session.get("import_batch_ids"),
            import_source_file=session.get("import_source_files"),
        )
        if not identity_key or identity_key not in devices:
            continue
        item = devices[identity_key]
        item["session_count"] += 1
        if has_explicit_session_metadata(session) and not is_bridge_inferred_session_source(session.get("session_source")):
            item["session_marker_session_count"] = int(item.get("session_marker_session_count", 0) or 0) + 1
        if session.get("session_key") and not is_bridge_inferred_session_source(session.get("session_source")):
            item["explicit_session_count"] += 1
        item["total_distance_km"] += float(session.get("distance_km") or 0.0)
        item["total_work_kj"] += float(session.get("work_kj") or 0.0)
        item["latest_session_status"] = session.get("status")
        item["latest_session_end_at"] = session.get("end_at")
        item["latest_session_title"] = session.get("title")
        item["latest_session_issues"] = session.get("issues_text")
        item["latest_session_duration_minutes"] = session.get("duration_minutes")
        item["status"] = session.get("status") or item["status"]

    items = []
    import_summary_cache: dict[str, dict] = {}
    for item in devices.values():
        packet_count = item.pop("_packet_age_count", 0)
        packet_sum = item.pop("_packet_age_sum", 0.0)
        item["packet_age_avg_ms"] = round(packet_sum / packet_count, 1) if packet_count else None
        item["total_distance_km"] = round(item["total_distance_km"], 1)
        item["total_work_kj"] = round(item["total_work_kj"], 1)
        item["signal_quality"] = item.get("latest_source_status") or item.get("status") or "archived"
        item["ingest_status"] = "good"
        if item["imported_rows"] and not item["tagged_history_rows"]:
            item["ingest_status"] = "warn"
        elif item["imported_rows"] and not item["realtime_rows"]:
            item["ingest_status"] = "warn"
        elif not item["imported_rows"] and not item["realtime_rows"]:
            item["ingest_status"] = "pending"
        raw_rows = int(item.get("prefixed_timestamp_rows", 0) or 0)
        derived_rows = int(item.get("derived_timestamp_rows", 0) or 0)
        adjusted_rows = int(item.get("timestamp_adjustment_rows", 0) or 0)
        if raw_rows or derived_rows or adjusted_rows:
            if derived_rows == 0 and adjusted_rows == 0:
                item["timestamp_quality"] = "good"
            elif raw_rows:
                item["timestamp_quality"] = "warn"
            else:
                item["timestamp_quality"] = "bad"
        else:
            item["timestamp_quality"] = "pending"
        item["timestamp_quality_summary"] = f"原始 {raw_rows} / 推导 {derived_rows} / 校正 {adjusted_rows}"
        if item["imported_rows"] and item["timestamp_quality"] == "bad":
            item["ingest_status"] = "bad"
        elif item["ingest_status"] == "good" and item["imported_rows"] and item["timestamp_quality"] == "warn":
            item["ingest_status"] = "warn"
        elif item["ingest_status"] == "good" and item["imported_rows"] and item.get("serial_missing"):
            item["ingest_status"] = "warn"
        if item.get("serial"):
            serial_value = str(item["serial"]).strip()
            item["export_urls"] = build_export_urls(serial=serial_value)
            if item.get("imported_rows"):
                import_summary = import_summary_cache.get(serial_value)
                if import_summary is None:
                    import_summary = load_history_import_summary(serial=serial_value)
                    import_summary_cache[serial_value] = import_summary
                attach_device_import_provenance(item, import_summary)
        else:
            identity_value = str(item.get("identity_key") or "").strip()
            item["export_urls"] = build_export_urls(identity=identity_value)
            if item.get("imported_rows") and identity_value:
                import_summary = import_summary_cache.get(identity_value)
                if import_summary is None:
                    import_summary = load_scoped_history_import_summary(identity=identity_value)
                    import_summary_cache[identity_value] = import_summary
                attach_device_import_provenance(item, import_summary)
        if item.get("status") not in {"bad", "warn"}:
            if item.get("packet_age_max_ms") is not None and item["packet_age_max_ms"] > HIGH_PACKET_AGE_THRESHOLD_MS:
                item["status"] = "warn"
            elif item.get("battery_floor_pct") is not None and item["battery_floor_pct"] < LOW_BATTERY_THRESHOLD_PCT:
                item["status"] = "warn"
            elif item.get("imported_rows") and item.get("serial_missing"):
                item["status"] = "warn"
            else:
                item["status"] = "good"
        attach_device_attention_summary(item)
        items.append(item)

    items.sort(key=lambda item: item.get("latest_recorded_at") or "", reverse=True)
    return {
        "summary": {
            "total": len(items),
            "online": 0,
            "needs_service": sum(1 for item in items if item.get("status") in {"warn", "bad", "service_due"}),
            "attention_devices": sum(1 for item in items if item.get("attention_flags")),
            "beta_firmware": sum(1 for item in items if "beta" in str(item.get("firmware", "")).lower()),
            "archived_devices": len(items),
            "archived_sessions": sum(int(item.get("session_count", 0)) for item in items),
        },
        "items": items[:recent_limit],
    }


def render_csv_export(rows: list[dict], fieldnames: list[str]) -> str:
    output = StringIO()
    output.write("\ufeff")
    writer = csv.DictWriter(output, fieldnames=fieldnames, lineterminator="\n", extrasaction="ignore")
    writer.writeheader()
    writer.writerows(rows)
    return output.getvalue()


def build_export_urls(*, serial: str | None = None, identity: str | None = None) -> dict[str, str]:
    params: dict[str, str] = {}
    if serial:
        params["serial"] = str(serial).strip()
    elif identity:
        params["identity"] = str(identity).strip()
    if not params:
        return {}
    query = urlencode(params)
    return {
        "snapshots_csv": f"/api/export/snapshots.csv?{query}",
        "sessions_csv": f"/api/export/sessions.csv?{query}",
        "diagnostics_json": f"/api/export/diagnostics.json?{query}",
    }


def export_history_csv(*, serial: str | None = None, identity: str | None = None) -> str:
    rows = query_recent_history(limit=10000, serial=serial, identity=identity)
    fieldnames = [
        "recorded_at", "source_mode", "source_status", "import_batch_id", "import_captured_at", "import_source_kind", "import_source_name", "import_source_file", "timestamp_source", "timestamp_adjusted",
        "session_key", "session_label", "session_source", "serial", "device_name", "firmware",
        "power_w", "cadence_rpm", "torque_nm", "speed_kph", "battery_pct", "temperature_c",
        "zero_offset_counts", "crank_revs", "packet_age_ms",
    ]
    return render_csv_export(rows, fieldnames)


def export_sessions_csv(limit: int = 5000, *, serial: str | None = None, identity: str | None = None) -> str:
    rows = list(reversed(collect_history_sessions(limit=limit, serial=serial, identity=identity)))
    fieldnames = [
        "title", "start_at", "end_at", "serial", "device_name", "firmware", "source_mode", "source_status",
        "import_batch_count", "import_batch_ids", "import_source_kinds", "import_source_names", "import_source_files", "latest_import_captured_at",
        "session_key", "session_label", "session_source",
        "snapshot_count", "active_samples", "idle_samples", "active_ratio_pct", "imported_samples", "realtime_samples", "unknown_source_samples", "imported_ratio_pct", "realtime_ratio_pct", "duration_seconds",
        "duration_minutes", "distance_km", "work_kj", "avg_power_w", "avg_active_power_w", "np_w",
        "peak_power_w", "avg_cadence_rpm", "peak_cadence_rpm", "packet_age_avg_ms", "packet_age_max_ms",
        "battery_start_pct", "battery_end_pct", "battery_delta_pct", "temperature_span_c",
        "prefixed_timestamp_samples", "raw_timestamp_ratio_pct", "derived_timestamp_samples", "timestamp_adjustment_samples",
        "session_marker_samples", "session_marker_ratio_pct", "session_identity_confidence", "session_identity_summary", "timestamp_quality", "status",
        "issues_text", "ended_by",
    ]
    return render_csv_export(rows, fieldnames)


def classify_source_mode(source_mode: object) -> str:
    mode = str(source_mode or "").strip().lower()
    if not mode:
        return "unknown"
    if mode == "demo":
        return "demo"
    if "history" in mode or "firmware" in mode or mode.endswith("_import") or mode == "imported":
        return "history_import"
    if mode.startswith("bridge") or mode.endswith("-http") or mode.endswith("-file") or mode.endswith("_http") or mode.endswith("_file") or mode == "live":
        return "realtime"
    return "unknown"


def summarize_history_sources(rows: list[dict]) -> dict:
    mode_counts: dict[str, int] = {}
    status_counts: dict[str, int] = {}
    kind_counts: dict[str, int] = {}
    realtime_devices: set[str] = set()
    imported_devices: set[str] = set()
    demo_devices: set[str] = set()
    latest_row = rows[-1] if rows else {}
    for row in rows:
        mode = str(row.get("source_mode") or "unknown")
        status = str(row.get("source_status") or "unknown")
        source_kind = classify_source_mode(mode)
        mode_counts[mode] = mode_counts.get(mode, 0) + 1
        status_counts[status] = status_counts.get(status, 0) + 1
        kind_counts[source_kind] = kind_counts.get(source_kind, 0) + 1
        device_identity = build_history_identity_key(row)
        if not device_identity:
            continue
        if source_kind == "realtime":
            realtime_devices.add(device_identity)
        elif source_kind == "history_import":
            imported_devices.add(device_identity)
        elif source_kind == "demo":
            demo_devices.add(device_identity)
    return {
        "latest_recorded_at": latest_row.get("recorded_at"),
        "latest_source_mode": latest_row.get("source_mode"),
        "latest_source_status": latest_row.get("source_status"),
        "top_modes": [{"mode": key, "count": value} for key, value in sorted(mode_counts.items(), key=lambda item: (-item[1], item[0]))[:4]],
        "top_statuses": [{"status": key, "count": value} for key, value in sorted(status_counts.items(), key=lambda item: (-item[1], item[0]))[:4]],
        "source_kinds": [{"kind": key, "count": value} for key, value in sorted(kind_counts.items(), key=lambda item: (-item[1], item[0]))],
        "realtime_rows": kind_counts.get("realtime", 0),
        "imported_rows": kind_counts.get("history_import", 0),
        "demo_rows": kind_counts.get("demo", 0),
        "realtime_devices": len(realtime_devices),
        "imported_devices": len(imported_devices),
        "demo_devices": len(demo_devices),
    }


def build_history_analytics(limit: int = 5000, *, serial: str | None = None, identity: str | None = None) -> dict:
    rows = query_history_rows_asc(limit=limit, serial=serial, identity=identity)
    sessions_payload = build_history_sessions(limit=limit, recent_limit=24, serial=serial, identity=identity)
    session_items = sessions_payload.get("items", [])
    latest_session = session_items[0] if session_items else None
    source_summary = summarize_history_sources(rows)
    packet_ages = [value for row in rows if (value := to_float(row.get("packet_age_ms"))) is not None]
    battery_values = [value for row in rows if (value := to_float(row.get("battery_pct"))) is not None]
    temperature_values = [value for row in rows if (value := to_float(row.get("temperature_c"))) is not None]
    active_rows = sum(1 for row in rows if is_active_snapshot(row))
    avg_packet_age_ms = round(sum(packet_ages) / len(packet_ages), 1) if packet_ages else None
    peak_packet_age_ms = round(max(packet_ages), 1) if packet_ages else None
    battery_floor_pct = round(min(battery_values), 1) if battery_values else None
    thermal_peak_c = round(max(temperature_values), 1) if temperature_values else None
    active_sample_ratio_pct = round((active_rows / len(rows)) * 100.0, 1) if rows else 0.0
    unique_devices = sorted({device_identity for row in rows if (device_identity := build_history_identity_key(row))})
    explicit_sessions = sessions_payload["summary"].get("explicit_sessions", 0)

    health_score = 100.0
    if latest_session and latest_session.get("status") == "warn":
        health_score -= 12
    if latest_session and latest_session.get("status") == "bad":
        health_score -= 24
    if avg_packet_age_ms is not None and avg_packet_age_ms > HIGH_PACKET_AGE_THRESHOLD_MS:
        health_score -= 18
    if battery_floor_pct is not None and battery_floor_pct < LOW_BATTERY_THRESHOLD_PCT:
        health_score -= 14
    if thermal_peak_c is not None and thermal_peak_c > HIGH_TEMPERATURE_THRESHOLD_C:
        health_score -= 12
    if active_sample_ratio_pct < 45:
        health_score -= 8
    health_score = int(round(clamp(health_score, 35.0, 100.0), 0))

    attention: list[dict] = []
    if avg_packet_age_ms is not None and avg_packet_age_ms > HIGH_PACKET_AGE_THRESHOLD_MS:
        attention.append({"severity": "bad", "title": "链路延迟偏高", "detail": f"平均包龄 {avg_packet_age_ms:.0f} ms，峰值 {peak_packet_age_ms:.0f} ms。"})
    if battery_floor_pct is not None and battery_floor_pct < LOW_BATTERY_THRESHOLD_PCT:
        attention.append({"severity": "warn", "title": "续航窗口偏低", "detail": f"历史最低电量 {battery_floor_pct:.0f}%，建议优先充电。"})
    if thermal_peak_c is not None and thermal_peak_c > HIGH_TEMPERATURE_THRESHOLD_C:
        attention.append({"severity": "bad", "title": "温漂风险上升", "detail": f"温度峰值达到 {thermal_peak_c:.1f}°C，建议复核热稳定性。"})
    if latest_session and latest_session.get("issues"):
        attention.append({"severity": "bad" if latest_session.get("status") == "bad" else "warn", "title": "最近自动会话建议复核", "detail": latest_session.get("issues_text", "状态需复查")})

    highlights = [
        {"label": "健康评分", "value": health_score, "unit": "/100", "tone": "good" if health_score >= 85 else "warn" if health_score >= 70 else "bad", "detail": "综合链路、续航、温度和会话质量得出的健康分。"},
        {"label": "自动会话", "value": sessions_payload["summary"]["total_sessions"], "unit": "sessions", "tone": "warn" if sessions_payload["summary"]["needs_attention"] else "good", "detail": f"已识别 {sessions_payload['summary']['total_sessions']} 段会话。"},
        {"label": "累计做功", "value": sessions_payload["summary"]["total_work_kj"], "unit": "kJ", "tone": "good", "detail": "基于历史快照积分得到。"},
        {"label": "检测里程", "value": sessions_payload["summary"]["total_distance_km"], "unit": "km", "tone": "good", "detail": f"覆盖 {len(unique_devices)} 台设备，活跃样本占比 {active_sample_ratio_pct:.0f}%。"},
    ]

    return {
        "summary": {
            "health_score": health_score,
            "total_rows": len(rows),
            "unique_devices": len(unique_devices),
            "realtime_rows": source_summary["realtime_rows"],
            "imported_rows": source_summary["imported_rows"],
            "demo_rows": source_summary["demo_rows"],
            "realtime_devices": source_summary["realtime_devices"],
            "imported_devices": source_summary["imported_devices"],
            "demo_devices": source_summary["demo_devices"],
            "total_sessions": sessions_payload["summary"]["total_sessions"],
            "explicit_sessions": explicit_sessions,
            "total_distance_km": sessions_payload["summary"]["total_distance_km"],
            "total_work_kj": sessions_payload["summary"]["total_work_kj"],
            "needs_attention": sessions_payload["summary"]["needs_attention"],
            "latest_status": sessions_payload["summary"]["latest_status"],
            "avg_packet_age_ms": avg_packet_age_ms,
            "battery_floor_pct": battery_floor_pct,
            "thermal_peak_c": thermal_peak_c,
            "active_sample_ratio_pct": active_sample_ratio_pct,
            "latest_recorded_at": source_summary["latest_recorded_at"],
            "latest_source_mode": source_summary["latest_source_mode"],
            "latest_source_status": source_summary["latest_source_status"],
            "source_modes": source_summary["top_modes"],
            "source_statuses": source_summary["top_statuses"],
            "source_kinds": source_summary["source_kinds"],
        },
        "highlights": highlights,
        "attention": attention,
        "latest_session": latest_session,
    }


def filter_device_registry(registry: dict, serial: str | None, identity: str | None = None) -> dict:
    identity_text = normalize_identity_key(identity)
    if not serial and not identity_text:
        return registry

    serial_text = str(serial or "").strip()
    items = [
        item
        for item in registry.get("items", [])
        if (
            serial_text
            and str(item.get("serial") or "").strip() == serial_text
        ) or (
            not serial_text
            and identity_text
            and identity_matches_filter(item.get("identity_key"), identity_text)
        )
    ]
    return {
        "summary": {
            **registry.get("summary", {}),
            "total": len(items),
            "online": sum(1 for item in items if str(item.get("status", "")).lower() in {"online", "connected"}),
            "needs_service": sum(1 for item in items if item.get("status") in {"warn", "bad", "service_due"}),
            "beta_firmware": sum(1 for item in items if "beta" in str(item.get("firmware", "")).lower()),
            "archived_devices": len(items),
            "archived_sessions": sum(int(item.get("session_count", 0)) for item in items),
        },
        "items": items,
    }


def merge_live_device_registry(
    data: dict,
    *,
    serial: str | None = None,
    identity: str | None = None,
    history_limit: int = 5000,
    recent_limit: int = 24,
) -> None:
    registry = filter_device_registry(
        build_device_history_registry(limit=history_limit, recent_limit=recent_limit, identity=identity),
        serial,
        identity,
    )
    devices = data.setdefault("devices", {})
    devices["items"] = list(registry.get("items", []))
    devices["summary"] = {**devices.get("summary", {}), **registry.get("summary", {})}

    live = data.get("live", {})
    device = live.get("device", {})
    source = live.get("source", {})
    ride = live.get("ride", {})
    live_serial = str(device.get("serial") or "").strip()
    if not live_serial:
        return
    if serial and live_serial != str(serial).strip():
        return
    live_identity = build_device_registry_identity(
        serial=live_serial,
        device_name=device.get("name"),
        firmware=device.get("firmware"),
        session_label=live.get("session", {}).get("label") if isinstance(live.get("session"), dict) else None,
    )[0]
    if identity and live_identity != normalize_identity_key(identity):
        return

    items = list(devices.get("items", []))
    serial_value = live_serial
    registry_item = {
        "name": serial_value,
        "owner": "当前连接设备",
        "identity_source": "serial",
        "identity_key": serial_value,
        "serial": serial_value,
        "serial_missing": False,
        "firmware": device.get("firmware"),
        "battery_pct": device.get("battery_pct"),
        "signal_quality": ride.get("signal_quality"),
        "status": "online" if source.get("status") == "connected" else source.get("status", "offline"),
        "last_seen": live.get("timestamp"),
        "first_seen": live.get("timestamp"),
        "history_rows": 0,
        "realtime_rows": 1,
        "imported_rows": 0,
        "demo_rows": 0,
        "session_count": 0,
        "explicit_session_count": 0,
        "tagged_history_rows": 0,
        "total_distance_km": 0.0,
        "total_work_kj": 0.0,
        "packet_age_avg_ms": to_float(ride.get("packet_age_ms")),
        "packet_age_max_ms": to_float(ride.get("packet_age_ms")),
        "ingest_status": "good",
        "export_urls": {
            **build_export_urls(serial=serial_value),
        },
    }
    registry_item["owner"] = device.get("name") or registry_item["owner"]
    registry_item["latest_recorded_at"] = live.get("timestamp")
    registry_item["latest_source_mode"] = source.get("mode")
    registry_item["latest_source_status"] = source.get("status")
    for index, item in enumerate(items):
        if item.get("name") == serial_value:
            merged = dict(item)
            if registry_item.get("owner") is not None:
                merged["owner"] = registry_item["owner"]
            if registry_item.get("firmware") is not None:
                merged["firmware"] = registry_item["firmware"]
            if registry_item.get("battery_pct") is not None:
                merged["battery_pct"] = registry_item["battery_pct"]
            merged["signal_quality"] = registry_item.get("signal_quality")
            merged["status"] = registry_item.get("status")
            merged["last_seen"] = registry_item.get("last_seen")
            merged["latest_recorded_at"] = registry_item.get("latest_recorded_at")
            merged["latest_source_mode"] = registry_item.get("latest_source_mode")
            merged["latest_source_status"] = registry_item.get("latest_source_status")
            merged["serial"] = registry_item.get("serial")
            merged["serial_missing"] = False
            merged["identity_source"] = "serial"
            merged["identity_key"] = registry_item.get("identity_key")
            merged["packet_age_avg_ms"] = registry_item.get("packet_age_avg_ms")
            merged["packet_age_max_ms"] = registry_item.get("packet_age_max_ms")
            merged["realtime_rows"] = max(int(item.get("realtime_rows", 0) or 0), 1)
            merged["export_urls"] = registry_item.get("export_urls", merged.get("export_urls", {}))
            items[index] = merged
            break
    else:
        items.insert(0, registry_item)

    for item in items:
        attach_device_attention_summary(item)

    devices["items"] = items[:recent_limit]
    summary = devices.setdefault("summary", {})
    summary["total"] = max(int(summary.get("total", 0)), len(items))
    summary["online"] = sum(1 for item in items if str(item.get("status", "")).lower() in {"online", "connected"})
    summary["needs_service"] = sum(1 for item in items if str(item.get("status", "")).lower() in {"service_due", "warn", "bad"})
    summary["attention_devices"] = sum(1 for item in items if item.get("attention_flags"))
    summary["beta_firmware"] = sum(1 for item in items if "beta" in str(item.get("firmware", "")).lower())


def build_auto_alerts(data: dict, analytics: dict) -> list[dict]:
    live = data.get("live", {})
    source = live.get("source", {})
    device = live.get("device", {})
    ride = live.get("ride", {})
    alerts: list[dict] = []
    packet_age_ms = to_float(ride.get("packet_age_ms")) or 0.0
    battery_pct = to_float(device.get("battery_pct"))
    temperature_c = to_float(device.get("temperature_c"))
    health_score = analytics.get("summary", {}).get("health_score")
    latest_session = analytics.get("latest_session") or {}

    if source.get("status") != "connected":
        alerts.append({"severity": "bad", "title": "实时链路未连接", "detail": "当前功率计链路不在线，建议检查桥接、蓝牙或串口连接。"})
    elif packet_age_ms > HIGH_PACKET_AGE_THRESHOLD_MS:
        alerts.append({"severity": "warn", "title": "实时链路延迟偏高", "detail": f"当前包龄约 {packet_age_ms:.0f} ms，建议检查桥接刷新频率和链路稳定性。"})
    if battery_pct is not None and battery_pct < LOW_BATTERY_THRESHOLD_PCT:
        alerts.append({"severity": "warn", "title": "设备电量偏低", "detail": f"当前电量约 {battery_pct:.0f}%，建议提前充电并评估广播功耗。"})
    if temperature_c is not None and temperature_c > HIGH_TEMPERATURE_THRESHOLD_C:
        alerts.append({"severity": "bad", "title": "设备温度偏高", "detail": f"当前温度约 {temperature_c:.1f}°C，建议暂停标定并观察温漂。"})
    if latest_session.get("issues"):
        alerts.append({"severity": "info", "title": "最近自动会话需复核", "detail": latest_session.get("issues_text", "建议复核会话质量。")})
    if health_score is not None and health_score < 75:
        alerts.append({"severity": "warn", "title": "商用健康分下降", "detail": f"当前综合健康分 {health_score}/100，建议优先处理延迟、温度或续航问题。"})
    return alerts


def build_auto_alerts_v2(data: dict, analytics: dict) -> list[dict]:
    return build_auto_alerts(data, analytics)


def build_ingest_recent_events(live_payload: dict, import_summary: dict) -> tuple[list[dict], float | None, str]:
    now = datetime.now().astimezone()
    source = live_payload.get("source", {})
    device = live_payload.get("device", {})
    ride = live_payload.get("ride", {})
    live_age_seconds = age_seconds(live_payload.get("timestamp"), now=now)
    packet_age_ms = to_float(ride.get("packet_age_ms")) or 0.0

    if source.get("status") != "connected":
        live_freshness = "bad"
    elif live_age_seconds is None:
        live_freshness = "pending"
    elif live_age_seconds > 15:
        live_freshness = "bad"
    elif live_age_seconds > 5 or packet_age_ms > HIGH_PACKET_AGE_THRESHOLD_MS:
        live_freshness = "warn"
    else:
        live_freshness = "good"

    events: list[dict] = []
    if live_age_seconds is None:
        events.append({"time": iso_now(), "title": "等待实时样本", "detail": "尚未收到带时间戳的实时桥接数据。", "tone": "pending"})
    else:
        events.append(
            {
                "time": live_payload.get("timestamp"),
                "title": "实时样本已入链",
                "detail": f"{source.get('mode', '-')} / {source.get('status', '-')} / {device.get('serial') or device.get('name') or '-'} / 距今 {live_age_seconds:.0f} 秒",
                "tone": live_freshness,
            }
        )
        events.append(
            {
                "time": live_payload.get("timestamp"),
                "title": "桥接链路鲜度",
                "detail": f"实时样本年龄 {live_age_seconds:.0f} 秒 / 包龄 {packet_age_ms:.0f} ms",
                "tone": live_freshness,
            }
        )

    for item in list(live_payload.get("events", []))[:2]:
        if not isinstance(item, dict):
            continue
        events.append(
            {
                "time": item.get("time") or live_payload.get("timestamp") or iso_now(),
                "title": item.get("title") or "桥接事件",
                "detail": item.get("detail") or "-",
                "tone": "info" if source.get("status") == "connected" else "warn",
            }
        )

    if import_summary:
        skipped = import_summary.get("missing_timestamp", 0) + import_summary.get("invalid_items", 0)
        session_count = summarize_history_session_count(import_summary)
        duration_seconds = to_float(import_summary.get("imported_duration_seconds"))
        prefixed_rows = int(import_summary.get("prefixed_timestamp_rows", 0) or 0)
        derived_rows = int(import_summary.get("derived_timestamp_rows", 0) or 0)
        adjusted_rows = int(import_summary.get("timestamp_adjustment_rows", 0) or 0)
        bridge_sequence_sessions = int(import_summary.get("bridge_sequence_session_count", 0) or 0)
        elapsed_reset_sessions = int(import_summary.get("elapsed_reset_session_count", 0) or 0)
        duration_text = "-"
        if duration_seconds is not None:
            duration_text = f"{duration_seconds / 60.0:.1f} min" if duration_seconds >= 60 else f"{duration_seconds:.0f} s"
        boundary_text = ""
        if bridge_sequence_sessions or elapsed_reset_sessions:
            boundary_text = f" / 自动切分 {bridge_sequence_sessions}"
            if elapsed_reset_sessions:
                boundary_text += f" (Elapsed 回绕 {elapsed_reset_sessions})"
        source_text = format_history_import_source(import_summary)
        source_suffix = f" / 来源 {source_text}" if source_text else ""
        import_event_detail = (
            f"入库 {import_summary.get('inserted', 0)}/{import_summary.get('normalized', 0)}"
            f" / 会话 {session_count}"
            f"{boundary_text}"
            f" / 跳过 {skipped}"
            f" / 去重 {import_summary.get('duplicates_ignored', 0)}"
            f" / 时长 {duration_text}"
            f" / 时间戳 原始 {prefixed_rows} 推导 {derived_rows} 校正 {adjusted_rows}"
            f"{source_suffix}"
        )
        events.append({"time": import_summary.get("stored_at") or iso_now(), "title": "最近历史导入", "detail": import_event_detail, "tone": "warn" if skipped else "good"})

    return events[:5], live_age_seconds, live_freshness


def merge_service_diagnostics(data: dict, *, serial: str | None = None, identity: str | None = None) -> dict:
    analytics = data.get("analytics") or build_history_analytics(limit=5000, serial=serial, identity=identity)
    import_summary = load_scoped_history_import_summary(serial=serial, identity=identity)
    live_payload = data.get("live", {})
    source = live_payload.get("source", {})
    device = live_payload.get("device", {})
    ride = live_payload.get("ride", {})
    summary = analytics.get("summary", {})
    latest_session = analytics.get("latest_session") or {}
    service = data.setdefault("service", {})
    diagnostics = list(service.get("diagnostics", []))
    packet_age_ms = to_float(ride.get("packet_age_ms")) or 0.0
    battery_pct = to_float(device.get("battery_pct"))
    temperature_c = to_float(device.get("temperature_c"))
    recent_events, live_age_seconds, live_freshness = build_ingest_recent_events(live_payload, import_summary)

    ingest = {
        "total_rows": summary.get("total_rows", 0),
        "unique_devices": summary.get("unique_devices", 0),
        "realtime_rows": summary.get("realtime_rows", 0),
        "imported_rows": summary.get("imported_rows", 0),
        "demo_rows": summary.get("demo_rows", 0),
        "realtime_devices": summary.get("realtime_devices", 0),
        "imported_devices": summary.get("imported_devices", 0),
        "demo_devices": summary.get("demo_devices", 0),
        "latest_recorded_at": summary.get("latest_recorded_at"),
        "latest_source_mode": summary.get("latest_source_mode"),
        "latest_source_status": summary.get("latest_source_status"),
        "source_modes": summary.get("source_modes", []),
        "source_statuses": summary.get("source_statuses", []),
        "source_kinds": summary.get("source_kinds", []),
        "live_age_seconds": round(live_age_seconds, 1) if live_age_seconds is not None else None,
        "live_freshness": live_freshness,
        "recent_events": recent_events,
        "import_summary": import_summary,
    }
    service["ingest"] = ingest
    top_mode_detail = " / ".join(f"{item['mode']} {item['count']}" for item in ingest["source_modes"][:3]) if ingest["source_modes"] else "暂无历史来源"
    import_value = "pending"
    if import_summary.get("normalized"):
        import_value = "warn" if import_summary.get("missing_timestamp") or import_summary.get("invalid_items") else "good"
    import_detail = "暂无历史导入摘要"
    if import_summary:
        session_labels = ", ".join(import_summary.get("session_marker_labels", import_summary.get("explicit_session_labels", []))[:2])
        session_count = summarize_history_session_count(import_summary)
        session_suffix = f" / 会话 {session_count}" if session_count else ""
        if session_labels:
            session_suffix += f" ({session_labels})"
        device_provenance = import_summary.get("device_provenance", [])
        device_count = int(import_summary.get("device_provenance_count", 0) or 0)
        device_suffix = f" / 设备 {device_count}" if device_count else ""
        if isinstance(device_provenance, list) and device_provenance:
            latest_device = device_provenance[0]
            latest_device_name = str(
                latest_device.get("serial")
                or latest_device.get("device_name")
                or latest_device.get("latest_firmware")
                or latest_device.get("identity")
                or ""
            ).strip()
            if latest_device_name:
                device_suffix += f" ({latest_device_name})"
        duration_seconds = to_float(import_summary.get("imported_duration_seconds"))
        prefixed_rows = int(import_summary.get("prefixed_timestamp_rows", 0) or 0)
        derived_rows = int(import_summary.get("derived_timestamp_rows", 0) or 0)
        adjusted_rows = int(import_summary.get("timestamp_adjustment_rows", 0) or 0)
        bridge_sequence_sessions = int(import_summary.get("bridge_sequence_session_count", 0) or 0)
        elapsed_reset_sessions = int(import_summary.get("elapsed_reset_session_count", 0) or 0)
        duration_suffix = ""
        if duration_seconds is not None:
            duration_suffix = f" / 时长 {duration_seconds / 60.0:.1f} min" if duration_seconds >= 60 else f" / 时长 {duration_seconds:.0f} s"
        boundary_suffix = ""
        if bridge_sequence_sessions or elapsed_reset_sessions:
            boundary_suffix = f" / 自动切分 {bridge_sequence_sessions}"
            if elapsed_reset_sessions:
                boundary_suffix += f" (Elapsed 回绕 {elapsed_reset_sessions})"
        timeline_suffix = ""
        if prefixed_rows or derived_rows or adjusted_rows:
            timeline_suffix = f" / 时间戳 原始 {prefixed_rows} 推导 {derived_rows} 校正 {adjusted_rows}"
        missing_serial_rows = int(import_summary.get("missing_serial_rows", 0) or 0)
        serial_suffix = f" / 无序列号 {missing_serial_rows}" if missing_serial_rows else ""
        source_text = format_history_import_source(import_summary)
        source_suffix = f" / 来源 {source_text}" if source_text else ""
        import_detail = (
            f"最近批次入库 {import_summary.get('inserted', 0)}/{import_summary.get('normalized', 0)}"
            f" / 跳过 {import_summary.get('missing_timestamp', 0) + import_summary.get('invalid_items', 0)}"
            f" / 去重 {import_summary.get('duplicates_ignored', 0)}"
        )
        import_detail = f"{import_detail}{device_suffix}{session_suffix}{boundary_suffix}{duration_suffix}{timeline_suffix}{serial_suffix}{source_suffix}"
    derived = [
        {"label": "链路时效", "value": "bad" if source.get("status") != "connected" or packet_age_ms > HIGH_PACKET_AGE_THRESHOLD_MS else "good", "detail": f"{source.get('mode', '-')} / 包龄 {packet_age_ms:.0f} ms / 综合健康分 {summary.get('health_score', '-')}"},
        {
            "label": "续航窗口",
            "value": "pending" if battery_pct is None else "warn" if battery_pct < LOW_BATTERY_THRESHOLD_PCT else "good",
            "detail": (
                f"当前电量 {battery_pct:.0f}% / 历史最低 {summary.get('battery_floor_pct', '-')}"
                if battery_pct is not None
                else f"当前未上报电量 / 历史最低 {summary.get('battery_floor_pct', '-')}"
            ),
        },
        {
            "label": "热稳定性",
            "value": "pending" if temperature_c is None else "bad" if temperature_c > HIGH_TEMPERATURE_THRESHOLD_C else "good",
            "detail": (
                f"实时温度 {temperature_c:.1f}°C / 历史峰值 {summary.get('thermal_peak_c', '-')}"
                if temperature_c is not None
                else f"当前未上报温度 / 历史峰值 {summary.get('thermal_peak_c', '-')}"
            ),
        },
        {"label": "自动会话质量", "value": latest_session.get("status", "pending"), "detail": latest_session.get("issues_text", "等待自动会话数据")},
        {"label": "历史归档", "value": "good", "detail": f"已累计 {summary.get('total_rows', 0)} 条快照 / {summary.get('total_sessions', 0)} 段会话"},
        {
            "label": "接入覆盖",
            "value": "good" if summary.get("realtime_rows", 0) else "warn" if summary.get("imported_rows", 0) else "pending",
            "detail": (
                f"实时 {summary.get('realtime_rows', 0)} 条 / {summary.get('realtime_devices', 0)} 台设备"
                f" / 历史导入 {summary.get('imported_rows', 0)} 条 / {summary.get('imported_devices', 0)} 台设备"
                f" / {top_mode_detail}"
                f" / 最近归档 {summary.get('latest_recorded_at') or '-'}"
            ),
        },
        {"label": "导入摘要", "value": import_value, "detail": import_detail},
    ]
    derived_labels = {item["label"] for item in derived}
    service["diagnostics"] = derived + [item for item in diagnostics if item.get("label") not in derived_labels]

    if latest_session and latest_session.get("status") in {"warn", "bad"}:
        queue = list(service.get("queue", []))
        auto_ticket = {
            "ticket": "AUTO-LAST-SESSION",
            "device": latest_session.get("serial") or device.get("serial") or "-",
            "issue": latest_session.get("issues_text", "自动会话异常"),
            "priority": "P1" if latest_session.get("status") == "bad" else "P2",
        }
        service["queue"] = [auto_ticket] + [item for item in queue if item.get("ticket") != auto_ticket["ticket"]]

    if service.get("workflow") is None:
        service["workflow"] = "zero"
    data["analytics"] = analytics
    return data


def merge_commercial_analytics(data: dict, *, serial: str | None = None, identity: str | None = None) -> dict:
    data = merge_service_diagnostics(data, serial=serial, identity=identity)
    analytics = data.get("analytics") or build_history_analytics(limit=5000, serial=serial, identity=identity)
    sessions_summary = data.setdefault("sessions", {}).setdefault("summary", {})
    sessions_summary["detected_sessions"] = analytics["summary"]["total_sessions"]
    sessions_summary["detected_distance_km"] = analytics["summary"]["total_distance_km"]
    sessions_summary["detected_work_kj"] = analytics["summary"]["total_work_kj"]
    sessions_summary["health_score"] = analytics["summary"]["health_score"]
    merge_live_device_registry(data, serial=serial, identity=identity)

    merged_alerts = []
    seen = set()
    for alert in build_auto_alerts(data, analytics) + list(data.get("alerts", [])):
        key = (alert.get("title"), alert.get("detail"))
        if key in seen:
            continue
        seen.add(key)
        merged_alerts.append(alert)
    data["alerts"] = merged_alerts[:8]
    data["analytics"] = analytics
    return data


def demo_live(now: float) -> dict:
    timestamp = datetime.fromtimestamp(now).astimezone().isoformat(timespec="seconds")
    return {
        "timestamp": timestamp,
        "source": {"mode": "demo", "status": "connected", "sample_rate_hz": 5},
        "device": {"name": "Cycle Power Meter", "firmware": "v0.9.8-commercial", "battery_pct": 86.4, "temperature_c": 28.5, "zero_offset_counts": 12, "tx_power_dbm": -8, "runtime_hours_est": 15.3, "serial": "PM-240324-001"},
        "ride": {"power_w": 246.0, "cadence_rpm": 87.2, "torque_nm": 44.7, "speed_kph": 31.8, "balance_left_pct": 49.7, "crank_revs": 1248, "avg10_power_w": 238.0, "avg60_power_w": 226.0, "packet_age_ms": 164, "signal_quality": "excellent"},
        "quality": {"imu_sync": "locked", "temperature_compensation": "pending", "cadence_reference": "imu_only", "power_model": "single_side_x2"},
        "workflow": {"recommended_step": "zero"},
        "events": [{"time": timestamp, "title": "演示数据在线", "detail": "当前尚未接入实时硬件，页面使用内置演示数据。"}],
    }


def demo_app() -> dict:
    live = demo_live(datetime.now().timestamp())
    return {
        "timestamp": live["timestamp"],
        "brand": {"name": "Power Meter Console", "edition": "Commercial Preview"},
        "live": live,
        "alerts": [{"severity": "info", "title": "等待真实数据", "detail": "外部程序持续写入 runtime/app.json 或 runtime/live.json 后，页面会切换到真实数据。"}],
        "sessions": {"summary": {"today_rides": 3, "today_distance_km": 118.4, "best_20min_w": 286, "weekly_tss": 487}, "items": [{"id": "ride-240324-am", "title": "晨骑阈值课", "date": "2026-03-24 06:40", "duration_min": 78, "distance_km": 42.6, "avg_power_w": 232, "np_w": 248, "avg_cadence_rpm": 86, "status": "synced"}, {"id": "ride-240323-pm", "title": "台架节奏骑", "date": "2026-03-23 19:18", "duration_min": 64, "distance_km": 0, "avg_power_w": 218, "np_w": 226, "avg_cadence_rpm": 89, "status": "review"}]},
        "devices": {"summary": {"online": 18, "total": 24, "needs_service": 3, "beta_firmware": 4}, "items": [{"name": "PM-240324-001", "owner": "试产用户 A", "firmware": "v0.9.8-commercial", "battery_pct": 86, "signal_quality": "excellent", "status": "online", "last_seen": live["timestamp"]}]},
        "service": {"diagnostics": [{"label": "零点稳定性", "value": "good", "detail": "最近 24 小时零点漂移 4 counts。"}, {"label": "温度补偿", "value": "pending", "detail": "已采集温区样本，尚未生成拟合曲线。"}, {"label": "踏频参考", "value": "imu_only", "detail": "商业版建议升级到 Hall + IMU 双参考。"}], "queue": [{"ticket": "SRV-1042", "device": "PM-240322-014", "issue": "低踏频爬坡时偶发功率尖峰", "priority": "P1"}], "workflow": "zero"},
        "releases": {"current": {"version": "v0.9.8-commercial", "channel": "production", "rollout_pct": 68}, "pipeline": [{"version": "v0.9.9-beta2", "channel": "beta", "status": "testing", "focus": "温度补偿拟合"}, {"version": "v1.0.0-rc1", "channel": "rc", "status": "queued", "focus": "整圈积分模型"}]}
    }


def merge_live_payload_sections(base_payload: object, override_payload: object) -> dict:
    base = deepcopy(base_payload) if isinstance(base_payload, dict) else {}
    override = override_payload if isinstance(override_payload, dict) else {}
    merged = dict(base)

    for section in ("source", "device", "ride", "quality", "workflow", "session"):
        base_section = base.get(section)
        override_section = override.get(section)
        merged_section = dict(base_section) if isinstance(base_section, dict) else {}
        if isinstance(override_section, dict):
            for key, value in override_section.items():
                if value is not None:
                    merged_section[key] = deepcopy(value)
        elif override_section is not None and section not in merged:
            merged_section = deepcopy(override_section)
        if merged_section:
            merged[section] = merged_section

    for key, value in override.items():
        if key in {"source", "device", "ride", "quality", "workflow", "session"}:
            continue
        if key == "events":
            if isinstance(value, list):
                merged[key] = deepcopy(value)
            continue
        if value is not None:
            merged[key] = deepcopy(value)

    return merged


def load_app_payload(*, persist_history: bool = True, serial: str | None = None, identity: str | None = None) -> dict:
    maybe_ingest_history_file()
    if APP_FILE.exists():
        try:
            data = json.loads(APP_FILE.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            data = demo_app()
            data["alerts"].insert(0, {"severity": "bad", "title": "app.json 解析失败", "detail": "runtime/app.json 不是合法 JSON，已回退到演示数据。"})
    else:
        data = demo_app()

    if LIVE_FILE.exists():
        try:
            live_payload = json.loads(LIVE_FILE.read_text(encoding="utf-8"))
            data["live"] = merge_live_payload_sections(data.get("live", {}), live_payload)
            data["timestamp"] = data["live"].get("timestamp", data.get("timestamp", iso_now()))
            data.setdefault("alerts", []).insert(0, {"severity": "info", "title": "已覆盖实时流", "detail": "当前实时区域优先使用 runtime/live.json，业务区域继续使用 app.json。"})
        except json.JSONDecodeError:
            data.setdefault("alerts", []).insert(0, {"severity": "bad", "title": "live.json 解析失败", "detail": "runtime/live.json 不是合法 JSON，已回退到 app.json 中的实时区域。"})

    live_identity = build_device_registry_identity(
        serial=data.get("live", {}).get("device", {}).get("serial"),
        device_name=data.get("live", {}).get("device", {}).get("name"),
        firmware=data.get("live", {}).get("device", {}).get("firmware"),
        session_label=data.get("live", {}).get("session", {}).get("label") if isinstance(data.get("live", {}).get("session"), dict) else None,
    )[0]
    if serial and str(data.get("live", {}).get("device", {}).get("serial") or "").strip() != str(serial).strip():
        data["live"] = {}
    if identity and live_identity != normalize_identity_key(identity):
        data["live"] = {}

    data = merge_commercial_analytics(data, serial=serial, identity=identity)
    if serial:
        data["serial_filter"] = str(serial).strip()
    if identity:
        data["identity_filter"] = str(identity).strip()
    if persist_history:
        persist_live_snapshot(data.get("live", {}))
    return data


def load_live_payload() -> dict:
    app = load_app_payload(persist_history=False)
    live = deepcopy(app.get("live", {}))
    if not live:
        live = demo_live(datetime.now().timestamp())
    persist_live_snapshot(live)
    return live


def build_diagnostics_export(limit: int = 5000, *, serial: str | None = None, identity: str | None = None) -> dict:
    maybe_ingest_history_file()
    data = load_app_payload(persist_history=False, serial=serial, identity=identity)
    analytics = data.get("analytics") or build_history_analytics(limit=limit, serial=serial, identity=identity)
    live = data.get("live", {})
    registry_data = {"live": live}
    merge_live_device_registry(registry_data, serial=serial, identity=identity, history_limit=limit, recent_limit=limit)
    device_registry = registry_data.get("devices", {})
    safe_recent_limit = max(1, min(limit, 120))
    return {
        "generated_at": iso_now(),
        "source": {
            "app_file": str(APP_FILE),
            "live_file": str(LIVE_FILE),
            "history_db": str(HISTORY_DB),
            "history_import_file": str(HISTORY_IMPORT_FILE),
        },
        "health": {"ok": True, "has_app_file": APP_FILE.exists(), "has_live_file": LIVE_FILE.exists(), "has_history_db": HISTORY_DB.exists(), "max_history_rows": MAX_HISTORY_ROWS, "health_score": analytics["summary"]["health_score"], "needs_attention": analytics["summary"]["needs_attention"], "total_sessions": analytics["summary"]["total_sessions"], "total_rows": analytics["summary"]["total_rows"]},
        "live": {"timestamp": live.get("timestamp"), "source": live.get("source", {}), "device": live.get("device", {}), "ride": live.get("ride", {})},
        "alerts": data.get("alerts", []),
        "service": {"workflow": data.get("service", {}).get("workflow"), "diagnostics": data.get("service", {}).get("diagnostics", []), "queue": data.get("service", {}).get("queue", []), "ingest": data.get("service", {}).get("ingest", {})},
        "analytics": analytics,
        "devices": device_registry,
        "serial_filter": serial,
        "identity_filter": identity,
        "history_import_summary": load_scoped_history_import_summary(serial=serial, identity=identity),
        "history_recent": {"summary": history_summary(serial=serial, identity=identity), "items": query_recent_history(limit=safe_recent_limit, serial=serial, identity=identity)},
        "history_sessions": build_history_sessions(limit=limit, serial=serial, identity=identity),
    }


class DashboardHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def _send_json(self, payload: object, status: HTTPStatus = HTTPStatus.OK) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _send_text(self, payload: str, content_type: str) -> None:
        body = payload.encode("utf-8")
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", content_type)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        serial = parse_text_param(parsed.query, "serial")
        identity = parse_text_param(parsed.query, "identity", maximum_length=240)
        if parsed.path == "/api/app":
            self._send_json(load_app_payload(serial=serial, identity=identity))
            return
        if parsed.path == "/api/live":
            self._send_json(load_live_payload())
            return
        if parsed.path == "/api/history/recent":
            maybe_ingest_history_file()
            limit = parse_limit_param(parsed.query, default=120)
            self._send_json({"summary": history_summary(serial=serial, identity=identity), "items": query_recent_history(limit=limit, serial=serial, identity=identity)})
            return
        if parsed.path == "/api/history/sessions":
            maybe_ingest_history_file()
            limit = parse_limit_param(parsed.query, default=5000)
            self._send_json(build_history_sessions(limit=limit, serial=serial, identity=identity))
            return
        if parsed.path == "/api/history/analytics":
            maybe_ingest_history_file()
            limit = parse_limit_param(parsed.query, default=5000)
            self._send_json(build_history_analytics(limit=limit, serial=serial, identity=identity))
            return
        if parsed.path == "/api/export/snapshots.csv":
            self._send_text(export_history_csv(serial=serial, identity=identity), "text/csv; charset=utf-8")
            return
        if parsed.path == "/api/export/sessions.csv":
            self._send_text(export_sessions_csv(serial=serial, identity=identity), "text/csv; charset=utf-8")
            return
        if parsed.path == "/api/export/diagnostics.json":
            self._send_json(build_diagnostics_export(serial=serial, identity=identity))
            return
        if parsed.path == "/api/health":
            maybe_ingest_history_file()
            analytics = build_history_analytics(limit=5000)
            self._send_json({"ok": True, "app_file": APP_FILE.exists(), "live_file": LIVE_FILE.exists(), "history_db": HISTORY_DB.exists(), "history_rows": analytics["summary"]["total_rows"], "health_score": analytics["summary"]["health_score"]})
            return
        if parsed.path == "/":
            self.path = "/index.html"
        return super().do_GET()

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        length = int(self.headers.get("Content-Length", "0"))
        raw = self.rfile.read(length) if length else b"{}"
        payload: object
        if parsed.path == "/api/ingest/history":
            try:
                payload = parse_history_ingest_request_body(raw, query=parsed.query)
            except (UnicodeDecodeError, json.JSONDecodeError, ValueError):
                self._send_json({"ok": False, "error": "invalid_json"}, HTTPStatus.BAD_REQUEST)
                return
        else:
            try:
                payload = json.loads(raw.decode("utf-8"))
            except json.JSONDecodeError:
                self._send_json({"ok": False, "error": "invalid_json"}, HTTPStatus.BAD_REQUEST)
                return

        if parsed.path == "/api/ingest/app":
            write_json(APP_FILE, payload)
            self._send_json({"ok": True})
            return
        if parsed.path == "/api/ingest/live":
            write_json(LIVE_FILE, payload)
            persist_live_snapshot(payload)
            self._send_json({"ok": True})
            return
        if parsed.path == "/api/ingest/history":
            summary = ingest_history_payload(payload, context={"source_kind": "history_api", "source_name": "API /api/ingest/history"})
            self._send_json({"ok": True, **summary})
            return
        self._send_json({"ok": False, "error": "not_found"}, HTTPStatus.NOT_FOUND)


def main() -> None:
    init_history_db()
    server = ThreadingHTTPServer(("127.0.0.1", 8787), DashboardHandler)
    print("Commercial dashboard running at http://127.0.0.1:8787")
    server.serve_forever()


if __name__ == "__main__":
    main()
