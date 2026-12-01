from __future__ import annotations

import csv
import tempfile
import unittest
from io import StringIO
from pathlib import Path

import preview_server


class PreviewServerHistoryTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        base = Path(self.temp_dir.name)
        preview_server.RUNTIME_DIR = base
        preview_server.HISTORY_DB = base / "history.db"
        preview_server.APP_FILE = base / "app.json"
        preview_server.LIVE_FILE = base / "live.json"
        preview_server.LAST_PERSISTED_SIGNATURE = None
        preview_server.init_history_db()

    def tearDown(self) -> None:
        self.temp_dir.cleanup()

    def test_persist_and_build_sessions(self) -> None:
        samples = [
            {
                "timestamp": "2026-03-25T13:00:00+08:00",
                "source": {"mode": "bridge_serial", "status": "connected"},
                "device": {"serial": "PM-TEST-001"},
                "ride": {"power_w": 240, "cadence_rpm": 88, "crank_revs": 10, "speed_kph": 31.2, "packet_age_ms": 180},
            },
            {
                "timestamp": "2026-03-25T13:00:02+08:00",
                "source": {"mode": "bridge_serial", "status": "connected"},
                "device": {"serial": "PM-TEST-001", "battery_pct": 86, "temperature_c": 29.1},
                "ride": {"power_w": 260, "cadence_rpm": 90, "crank_revs": 11, "speed_kph": 31.6, "packet_age_ms": 210},
            },
            {
                "timestamp": "2026-03-25T13:20:00+08:00",
                "source": {"mode": "bridge_serial", "status": "connected"},
                "device": {"serial": "PM-TEST-001", "battery_pct": 84, "temperature_c": 29.8},
                "ride": {"power_w": 180, "cadence_rpm": 80, "crank_revs": 3, "speed_kph": 28.4, "packet_age_ms": 240},
            },
        ]

        for sample in samples:
            preview_server.persist_live_snapshot(sample)

        history = preview_server.query_recent_history(limit=10)
        self.assertEqual(len(history), 3)

        sessions = preview_server.build_history_sessions(limit=100)
        self.assertEqual(sessions["summary"]["total_sessions"], 2)
        self.assertEqual(len(sessions["items"]), 2)
        self.assertEqual(sessions["items"][0]["peak_power_w"], 180.0)
        self.assertEqual(sessions["items"][1]["peak_power_w"], 260.0)
        self.assertGreater(sessions["items"][1]["work_kj"], 0.0)
        self.assertIn("status", sessions["items"][0])

        analytics = preview_server.build_history_analytics(limit=100)
        self.assertEqual(analytics["summary"]["total_sessions"], 2)
        self.assertGreaterEqual(analytics["summary"]["health_score"], 35)
        self.assertEqual(len(analytics["highlights"]), 4)

    def test_analytics_flags_low_battery_and_latency(self) -> None:
        samples = [
            {
                "timestamp": "2026-03-25T15:00:00+08:00",
                "source": {"mode": "bridge_serial", "status": "connected"},
                "device": {"serial": "PM-TEST-002", "battery_pct": 18, "temperature_c": 54.2},
                "ride": {"power_w": 310, "cadence_rpm": 78, "crank_revs": 30, "speed_kph": 18.2, "packet_age_ms": 1450},
            },
            {
                "timestamp": "2026-03-25T15:00:03+08:00",
                "source": {"mode": "bridge_serial", "status": "connected"},
                "device": {"serial": "PM-TEST-002", "battery_pct": 17, "temperature_c": 54.8},
                "ride": {"power_w": 295, "cadence_rpm": 76, "crank_revs": 31, "speed_kph": 18.0, "packet_age_ms": 1520},
            },
        ]

        for sample in samples:
            preview_server.persist_live_snapshot(sample)

        analytics = preview_server.build_history_analytics(limit=100)
        sessions = preview_server.build_history_sessions(limit=100)
        self.assertGreaterEqual(len(analytics["attention"]), 3)
        self.assertLess(analytics["summary"]["health_score"], 85)
        self.assertEqual(sessions["items"][0]["ended_by"], "end_of_range")
        self.assertEqual(sessions["items"][0]["status"], "bad")

    def test_sessions_track_activity_and_reset_breaks(self) -> None:
        samples = [
            {
                "timestamp": "2026-03-25T13:00:00+08:00",
                "source": {"mode": "bridge_serial", "status": "connected"},
                "device": {"serial": "PM-TEST-001", "battery_pct": 82},
                "ride": {"power_w": 0, "cadence_rpm": 0, "crank_revs": 10, "packet_age_ms": 120},
            },
            {
                "timestamp": "2026-03-25T13:00:05+08:00",
                "source": {"mode": "bridge_serial", "status": "connected"},
                "device": {"serial": "PM-TEST-001", "battery_pct": 82},
                "ride": {"power_w": 260, "cadence_rpm": 92, "crank_revs": 11, "packet_age_ms": 130},
            },
            {
                "timestamp": "2026-03-25T13:00:10+08:00",
                "source": {"mode": "bridge_serial", "status": "connected"},
                "device": {"serial": "PM-TEST-001", "battery_pct": 82},
                "ride": {"power_w": 240, "cadence_rpm": 88, "crank_revs": 12, "packet_age_ms": 110},
            },
            {
                "timestamp": "2026-03-25T13:10:00+08:00",
                "source": {"mode": "bridge_serial", "status": "connected"},
                "device": {"serial": "PM-TEST-001", "battery_pct": 80},
                "ride": {"power_w": 180, "cadence_rpm": 80, "crank_revs": 2, "packet_age_ms": 150},
            },
        ]

        for sample in samples:
            preview_server.persist_live_snapshot(sample)

        sessions = preview_server.build_history_sessions(limit=100)
        newest = sessions["items"][0]
        older = sessions["items"][1]

        self.assertEqual(sessions["summary"]["total_sessions"], 2)
        self.assertEqual(newest["ended_by"], "end_of_range")
        self.assertEqual(older["ended_by"], "gap_timeout")
        self.assertEqual(older["active_samples"], 2)
        self.assertEqual(older["idle_samples"], 1)
        self.assertAlmostEqual(older["active_ratio_pct"], 66.7, places=1)
        self.assertEqual(older["duration_seconds"], 10.0)

    def test_export_sessions_csv_includes_all_detected_sessions(self) -> None:
        samples = [
            {
                "timestamp": "2026-03-25T13:00:00+08:00",
                "source": {"mode": "bridge_serial", "status": "connected"},
                "device": {"serial": "PM-TEST-001"},
                "ride": {"power_w": 220, "cadence_rpm": 85, "crank_revs": 10},
            },
            {
                "timestamp": "2026-03-25T13:06:00+08:00",
                "source": {"mode": "bridge_serial", "status": "connected"},
                "device": {"serial": "PM-TEST-001"},
                "ride": {"power_w": 230, "cadence_rpm": 86, "crank_revs": 11},
            },
            {
                "timestamp": "2026-03-25T13:12:00+08:00",
                "source": {"mode": "bridge_serial", "status": "connected"},
                "device": {"serial": "PM-TEST-001"},
                "ride": {"power_w": 210, "cadence_rpm": 82, "crank_revs": 12},
            },
        ]

        for sample in samples:
            preview_server.persist_live_snapshot(sample)

        csv_output = preview_server.export_sessions_csv(limit=100)
        lines = [line for line in csv_output.strip().splitlines() if line]
        rows = list(csv.DictReader(StringIO(csv_output.lstrip("\ufeff"))))

        self.assertEqual(len(lines), 4)
        self.assertIn("active_samples", lines[0])
        self.assertIn("ended_by", lines[0])
        self.assertIn("distance_km", lines[0])
        self.assertIn("work_kj", lines[0])
        self.assertIn("status", lines[0])
        self.assertIn("issues_text", lines[0])
        self.assertIn("end_of_range", lines[1])
        self.assertIn("gap_timeout", lines[2])
        self.assertIn("gap_timeout", lines[3])
        self.assertEqual(len(rows), 3)
        self.assertEqual(rows[0]["ended_by"], "end_of_range")
        self.assertEqual(rows[0]["status"], "good")
        self.assertGreaterEqual(float(rows[0]["distance_km"]), 0.0)
        self.assertGreaterEqual(float(rows[0]["work_kj"]), 0.0)

    def test_history_batch_normalization_and_persist_supports_flat_items(self) -> None:
        batch = {
            "items": [
                {
                    "recorded_at": "2026-03-25T16:00:00+08:00",
                    "source_mode": "firmware_csv",
                    "serial": "PM-IMPORT-001",
                    "power_w": 205,
                    "cadence_rpm": 84,
                    "torque_nm": 41.2,
                    "speed_kph": 29.4,
                    "crank_revs": 100,
                    "battery_pct": 74,
                    "temperature_c": 31.5,
                    "packet_age_ms": 40,
                },
                {
                    "recorded_at": "2026-03-25T16:00:02+08:00",
                    "source": {"mode": "firmware_csv", "status": "imported"},
                    "device": {"serial": "PM-IMPORT-001", "battery_pct": 74, "temperature_c": 31.7},
                    "ride": {"power_w": 218, "cadence_rpm": 85, "torque_nm": 42.8, "speed_kph": 29.8, "crank_revs": 101},
                },
            ]
        }

        normalized = preview_server.normalize_history_batch(batch)
        self.assertEqual(len(normalized), 2)
        self.assertEqual(normalized[0]["timestamp"], "2026-03-25T16:00:00+08:00")
        self.assertEqual(normalized[0]["source"]["mode"], "firmware_csv")
        self.assertEqual(normalized[0]["source"]["status"], "imported")
        self.assertEqual(normalized[0]["device"]["serial"], "PM-IMPORT-001")
        self.assertEqual(normalized[1]["ride"]["power_w"], 218)

        inserted = preview_server.persist_history_snapshots(normalized)
        self.assertEqual(inserted, 2)

        history = preview_server.query_recent_history(limit=10)
        self.assertEqual(len(history), 2)
        self.assertEqual(history[0]["source_mode"], "firmware_csv")
        self.assertEqual(history[1]["serial"], "PM-IMPORT-001")

        sessions = preview_server.build_history_sessions(limit=100)
        self.assertEqual(sessions["summary"]["total_sessions"], 1)
        self.assertGreater(sessions["summary"]["total_work_kj"], 0.0)

    def test_history_batch_drops_placeholder_session_metadata(self) -> None:
        inserted = preview_server.persist_history_snapshots(
            preview_server.normalize_history_batch(
                {
                    "items": [
                        {
                            "recorded_at": "2026-03-25T16:10:00+08:00",
                            "source_mode": "firmware_csv",
                            "source_status": "imported",
                            "serial": "PM-IMPORT-NULL-001",
                            "session_key": "unknown",
                            "session_label": "n/a",
                            "power_w": 205,
                            "cadence_rpm": 84,
                            "crank_revs": 100,
                        }
                    ]
                }
            )
        )

        history = preview_server.query_recent_history(limit=10)

        self.assertEqual(inserted, 1)
        self.assertIsNone(history[0]["session_key"])
        self.assertIsNone(history[0]["session_label"])

    def test_history_batch_drops_placeholder_serial_metadata(self) -> None:
        normalized = preview_server.normalize_history_batch(
            {
                "items": [
                    {
                        "recorded_at": "2026-03-25T16:12:00+08:00",
                        "source_mode": "firmware_csv",
                        "source_status": "imported",
                        "serial": "unknown",
                        "device_name": "Bench Archive",
                        "power_w": 205,
                        "cadence_rpm": 84,
                        "crank_revs": 100,
                    }
                ]
            }
        )

        inserted = preview_server.persist_history_snapshots(normalized)
        history = preview_server.query_recent_history(limit=10)
        registry = preview_server.build_device_history_registry(limit=100, recent_limit=10)

        self.assertEqual(inserted, 1)
        self.assertIsNone(normalized[0]["device"]["serial"])
        self.assertIsNone(history[0]["serial"])
        self.assertTrue(registry["items"][0]["serial_missing"])

    def test_history_batch_deduplicates_repeated_imports(self) -> None:
        batch = {
            "items": [
                {
                    "recorded_at": "2026-03-25T16:20:00+08:00",
                    "source_mode": "firmware_csv",
                    "serial": "PM-IMPORT-REPEAT-001",
                    "power_w": 232,
                    "cadence_rpm": 89,
                    "crank_revs": 220,
                },
                {
                    "recorded_at": "2026-03-25T16:20:02+08:00",
                    "source_mode": "firmware_csv",
                    "serial": "PM-IMPORT-REPEAT-001",
                    "power_w": 238,
                    "cadence_rpm": 90,
                    "crank_revs": 221,
                },
            ]
        }

        normalized = preview_server.normalize_history_batch(batch)
        first_inserted = preview_server.persist_history_snapshots(normalized)
        preview_server.LAST_PERSISTED_SIGNATURE = None
        second_inserted = preview_server.persist_history_snapshots(normalized)

        history = preview_server.query_recent_history(limit=10)
        sessions = preview_server.build_history_sessions(limit=100)

        self.assertEqual(first_inserted, 2)
        self.assertEqual(second_inserted, 0)
        self.assertEqual(len(history), 2)
        self.assertEqual(sessions["summary"]["total_sessions"], 1)

    def test_parse_history_import_text_accepts_markdown_fenced_ndjson(self) -> None:
        payload = preview_server.parse_history_import_text(
            """```json
{"batch_id":"fenced-import-20260325","source":{"kind":"firmware_export","name":"Clipboard Paste","file":"exports/fenced.ndjson"}}
{"recorded_at":"2026-03-25T16:20:00+08:00","source_mode":"firmware_csv","session_label":"Warmup","firmware":"v3.0.0-commercial","power_w":232,"cadence_rpm":89,"crank_revs":220}
```"""
        )

        self.assertEqual(payload["batch_id"], "fenced-import-20260325")
        self.assertEqual(payload["source_kind"], "firmware_export")
        self.assertEqual(payload["source_name"], "Clipboard Paste")
        self.assertEqual(payload["source_file"], "exports/fenced.ndjson")
        self.assertEqual(len(payload["items"]), 1)
        self.assertEqual(payload["items"][0]["session_label"], "Warmup")

    def test_parse_history_ingest_request_body_accepts_ndjson_bytes(self) -> None:
        payload = preview_server.parse_history_ingest_request_body(
            b'{"batch_id":"ndjson-api-20260325","source":{"kind":"firmware_export","name":"NDJSON API"}}\n'
            b'{"recorded_at":"2026-03-25T16:20:00+08:00","source_mode":"firmware_csv","serial":"PM-NDJSON-001","power_w":232,"cadence_rpm":89,"crank_revs":220}\n'
            b'{"recorded_at":"2026-03-25T16:20:02+08:00","source_mode":"firmware_csv","serial":"PM-NDJSON-001","power_w":238,"cadence_rpm":90,"crank_revs":221}\n'
        )

        self.assertEqual(payload["source_kind"], "firmware_export")
        self.assertEqual(payload["source_name"], "NDJSON API")
        summary = preview_server.ingest_history_payload(
            payload,
            context={"source_kind": "history_api", "source_name": "API /api/ingest/history"},
        )
        history = preview_server.query_recent_history(limit=10)

        self.assertEqual(summary["batch_id"], "ndjson-api-20260325")
        self.assertEqual(summary["received"], 2)
        self.assertEqual(summary["inserted"], 2)
        self.assertEqual(summary["source_kind"], "history_api")
        self.assertEqual(len(history), 2)
        self.assertEqual(history[0]["serial"], "PM-NDJSON-001")

    def test_parse_history_ingest_request_body_accepts_utf16_ndjson_bytes(self) -> None:
        payload = preview_server.parse_history_ingest_request_body(
            (
                '{"batch_id":"ndjson-api-utf16-20260325","source":{"kind":"firmware_export","name":"UTF16 NDJSON API"}}\n'
                '{"recorded_at":"2026-03-25T16:20:00+08:00","source_mode":"firmware_csv","serial":"PM-NDJSON-UTF16-001","power_w":232,"cadence_rpm":89,"crank_revs":220}\n'
                '{"recorded_at":"2026-03-25T16:20:02+08:00","source_mode":"firmware_csv","serial":"PM-NDJSON-UTF16-001","power_w":238,"cadence_rpm":90,"crank_revs":221}\n'
            ).encode("utf-16"),
        )

        self.assertEqual(payload["source_kind"], "firmware_export")
        self.assertEqual(payload["source_name"], "UTF16 NDJSON API")
        summary = preview_server.ingest_history_payload(
            payload,
            context={"source_kind": "history_api", "source_name": "API /api/ingest/history"},
        )
        history = preview_server.query_recent_history(limit=10)

        self.assertEqual(summary["batch_id"], "ndjson-api-utf16-20260325")
        self.assertEqual(summary["received"], 2)
        self.assertEqual(summary["inserted"], 2)
        self.assertEqual(history[0]["serial"], "PM-NDJSON-UTF16-001")

    def test_parse_history_ingest_request_body_accepts_csv_bytes(self) -> None:
        payload = preview_server.parse_history_ingest_request_body(
            (
                "recorded_at,source_mode,source_status,serial,device_name,firmware,session_key,session_label,power_w,cadence_rpm,crank_revs,packet_age_ms\n"
                "2026-03-25T16:20:00+08:00,firmware_csv,imported,PM-CSV-001,Bench CSV,v3.2.0-commercial,fw-history-301,Threshold Build,232,89,220,140\n"
                "2026-03-25T16:20:02+08:00,firmware_csv,imported,PM-CSV-001,Bench CSV,v3.2.0-commercial,fw-history-301,Threshold Build,238,90,221,135\n"
            ).encode("utf-8"),
            query="source_name=CSV%20API&source_file=clipboard://history.csv",
        )

        self.assertEqual(payload["source"]["kind"], "history_csv")
        self.assertEqual(payload["source"]["name"], "CSV API")
        self.assertEqual(payload["source"]["file"], "clipboard://history.csv")
        self.assertEqual(payload["_parse_stats"]["format"], "csv")

        summary = preview_server.ingest_history_payload(
            payload,
            context={"source_kind": "history_api", "source_name": "API /api/ingest/history"},
        )
        history = preview_server.query_recent_history(limit=10)

        self.assertEqual(summary["received"], 2)
        self.assertEqual(summary["inserted"], 2)
        self.assertEqual(history[0]["serial"], "PM-CSV-001")
        self.assertEqual(history[0]["session_key"], "fw-history-301")

    def test_parse_history_ingest_request_body_accepts_tsv_bytes(self) -> None:
        payload = preview_server.parse_history_ingest_request_body(
            (
                "recorded_at\tsource_mode\tserial\tfirmware\tpower_w\tcadence_rpm\tcrank_revs\n"
                "2026-03-25T16:30:00+08:00\tfirmware_csv\tPM-TSV-001\tv3.2.1-commercial\t242\t91\t320\n"
                "2026-03-25T16:30:02+08:00\tfirmware_csv\tPM-TSV-001\tv3.2.1-commercial\t246\t92\t321\n"
            ).encode("utf-8"),
            query="input_format=tsv&source_name=TSV%20API&source_file=clipboard://history.tsv",
        )

        self.assertEqual(payload["source"]["kind"], "history_tsv")
        self.assertEqual(payload["source"]["name"], "TSV API")
        self.assertEqual(payload["source"]["file"], "clipboard://history.tsv")
        self.assertEqual(payload["_parse_stats"]["format"], "tsv")

        summary = preview_server.ingest_history_payload(
            payload,
            context={"source_kind": "history_api", "source_name": "API /api/ingest/history"},
        )
        history = preview_server.query_recent_history(limit=10)

        self.assertEqual(summary["received"], 2)
        self.assertEqual(summary["inserted"], 2)
        self.assertEqual(history[0]["serial"], "PM-TSV-001")
        self.assertEqual(history[0]["source_mode"], "firmware_csv")

    def test_parse_history_ingest_request_body_accepts_raw_firmware_text(self) -> None:
        payload = preview_server.parse_history_ingest_request_body(
            (
                "Firmware: v3.2.0-commercial\n"
                "Device serial: PM-FW-TEXT-001\n"
                "Session ID=fw-history-201; Session label=Threshold Build\n"
                "Time=09:00:01.100; Power=282W; Cadence=91rpm; Crank revs=1602\n"
                "Time=09:00:02.250; Power=295W; Cadence=93rpm; Crank revs=1603\n"
            ).encode("utf-8"),
            query=(
                "input_format=firmware-text&history_start=2026-03-26T09:00:00%2B08:00"
                "&source_name=Clipboard%20Firmware%20Text&source_file=clipboard://firmware-history"
            ),
        )

        self.assertEqual(payload["source"]["kind"], "firmware_text")
        self.assertEqual(payload["source"]["name"], "Clipboard Firmware Text")
        self.assertEqual(payload["source"]["file"], "clipboard://firmware-history")

        summary = preview_server.ingest_history_payload(
            payload,
            context={"source_kind": "history_api", "source_name": "API /api/ingest/history"},
        )
        history = preview_server.query_recent_history(limit=10)

        self.assertEqual(summary["received"], 2)
        self.assertEqual(summary["inserted"], 2)
        self.assertEqual(summary["source_kind"], "history_api")
        self.assertEqual(history[0]["serial"], "PM-FW-TEXT-001")
        self.assertEqual(history[0]["timestamp_source"], "inline_timestamp")

    def test_parse_history_ingest_request_body_accepts_utf16_firmware_text(self) -> None:
        payload = preview_server.parse_history_ingest_request_body(
            (
                "Firmware: v3.2.0-commercial\n"
                "Device serial: PM-FW-TEXT-UTF16-001\n"
                "Session ID=fw-history-202; Session label=Threshold Build\n"
                "Time=09:00:01.100; Power=282W; Cadence=91rpm; Crank revs=1602\n"
                "Time=09:00:02.250; Power=295W; Cadence=93rpm; Crank revs=1603\n"
            ).encode("utf-16"),
            query=(
                "input_format=firmware-text&history_start=2026-03-26T09:00:00%2B08:00"
                "&source_name=UTF16%20Clipboard%20Firmware%20Text&source_file=clipboard://firmware-history-utf16"
            ),
        )

        self.assertEqual(payload["source"]["kind"], "firmware_text")
        self.assertEqual(payload["source"]["name"], "UTF16 Clipboard Firmware Text")
        self.assertEqual(payload["source"]["file"], "clipboard://firmware-history-utf16")

        summary = preview_server.ingest_history_payload(
            payload,
            context={"source_kind": "history_api", "source_name": "API /api/ingest/history"},
        )
        history = preview_server.query_recent_history(limit=10)

        self.assertEqual(summary["received"], 2)
        self.assertEqual(summary["inserted"], 2)
        self.assertEqual(history[0]["serial"], "PM-FW-TEXT-UTF16-001")
        self.assertEqual(history[0]["timestamp_source"], "inline_timestamp")

    def test_history_sessions_split_on_import_source_change_without_device_identity(self) -> None:
        summary = preview_server.ingest_history_payload(
            {
                "batch_id": "archived-mixed-20260325",
                "captured_at": "2026-03-25T17:30:00+08:00",
                "source": {
                    "kind": "firmware_export",
                    "name": "Mixed Export",
                },
                "items": [
                    {
                        "recorded_at": "2026-03-25T17:00:00+08:00",
                        "source_mode": "firmware_csv",
                        "source_status": "imported",
                        "session_label": "Warmup",
                        "firmware": "v3.0.0-commercial",
                        "import_source_file": "exports/bench-alpha.ndjson",
                        "power_w": 220,
                        "cadence_rpm": 86,
                        "crank_revs": 100,
                    },
                    {
                        "recorded_at": "2026-03-25T17:00:02+08:00",
                        "source_mode": "firmware_csv",
                        "source_status": "imported",
                        "session_label": "Warmup",
                        "firmware": "v3.0.0-commercial",
                        "import_source_file": "exports/bench-beta.ndjson",
                        "power_w": 228,
                        "cadence_rpm": 88,
                        "crank_revs": 108,
                    },
                ],
            }
        )

        sessions = preview_server.build_history_sessions(limit=100, recent_limit=10)

        self.assertEqual(summary["device_provenance_count"], 2)
        self.assertEqual(sessions["summary"]["total_sessions"], 2)
        self.assertEqual(
            {item["ended_by"] for item in sessions["items"]},
            {"import_source_change", "end_of_range"},
        )
        self.assertEqual(
            {item["import_source_files"] for item in sessions["items"]},
            {"exports/bench-alpha.ndjson", "exports/bench-beta.ndjson"},
        )

    def test_history_sessions_split_on_reused_import_source_path_across_batches(self) -> None:
        preview_server.ingest_history_payload(
            {
                "batch_id": "repeat-path-20260325-a",
                "captured_at": "2026-03-25T18:00:00+08:00",
                "source": {
                    "kind": "firmware_export",
                    "name": "Bench Export A",
                },
                "items": [
                    {
                        "recorded_at": "2026-03-25T18:00:00+08:00",
                        "source_mode": "firmware_csv",
                        "source_status": "imported",
                        "session_label": "Warmup",
                        "firmware": "v3.0.0-commercial",
                        "import_source_file": "exports/latest.ndjson",
                        "power_w": 210,
                        "cadence_rpm": 84,
                        "crank_revs": 100,
                    }
                ],
            }
        )
        preview_server.ingest_history_payload(
            {
                "batch_id": "repeat-path-20260326-b",
                "captured_at": "2026-03-26T18:00:00+08:00",
                "source": {
                    "kind": "firmware_export",
                    "name": "Bench Export B",
                },
                "items": [
                    {
                        "recorded_at": "2026-03-25T18:00:02+08:00",
                        "source_mode": "firmware_csv",
                        "source_status": "imported",
                        "session_label": "Warmup",
                        "firmware": "v3.0.0-commercial",
                        "import_source_file": "exports/latest.ndjson",
                        "power_w": 218,
                        "cadence_rpm": 86,
                        "crank_revs": 108,
                    }
                ],
            }
        )

        sessions = preview_server.build_history_sessions(limit=100, recent_limit=10)

        self.assertEqual(sessions["summary"]["total_sessions"], 2)
        self.assertEqual(
            {item["ended_by"] for item in sessions["items"]},
            {"import_source_change", "end_of_range"},
        )
        self.assertEqual(
            {item["import_batch_ids"] for item in sessions["items"]},
            {"repeat-path-20260325-a", "repeat-path-20260326-b"},
        )
        self.assertEqual(
            {item["import_source_files"] for item in sessions["items"]},
            {"exports/latest.ndjson"},
        )

    def test_init_history_db_removes_legacy_duplicate_rows(self) -> None:
        sample = {
            "timestamp": "2026-03-25T17:00:00+08:00",
            "source": {"mode": "bridge_serial", "status": "connected"},
            "device": {"serial": "PM-LEGACY-001"},
            "ride": {"power_w": 245, "cadence_rpm": 87, "crank_revs": 320},
        }

        preview_server.persist_live_snapshot(sample)
        preview_server.LAST_PERSISTED_SIGNATURE = None
        with preview_server.history_connection() as conn:
            conn.execute("DROP INDEX IF EXISTS idx_snapshots_identity")
            conn.execute(
                """
                INSERT INTO snapshots (
                    recorded_at,
                    source_mode,
                    source_status,
                    serial,
                    power_w,
                    cadence_rpm,
                    torque_nm,
                    speed_kph,
                    battery_pct,
                    temperature_c,
                    zero_offset_counts,
                    crank_revs,
                    packet_age_ms
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    sample["timestamp"],
                    sample["source"]["mode"],
                    sample["source"]["status"],
                    sample["device"]["serial"],
                    sample["ride"]["power_w"],
                    sample["ride"]["cadence_rpm"],
                    None,
                    None,
                    None,
                    None,
                    None,
                    sample["ride"]["crank_revs"],
                    None,
                ),
            )
            conn.commit()

        preview_server.init_history_db()
        history = preview_server.query_recent_history(limit=10)

        self.assertEqual(len(history), 1)
        self.assertEqual(history[0]["serial"], "PM-LEGACY-001")

    def test_history_batch_rejects_items_without_timestamp(self) -> None:
        normalized = preview_server.normalize_history_batch(
            {
                "items": [
                    {"serial": "PM-BAD-001", "power_w": 200, "cadence_rpm": 88},
                    {"recorded_at": "2026-03-25T16:10:00+08:00", "serial": "PM-GOOD-001", "power_w": 210},
                ]
            }
        )

        self.assertEqual(len(normalized), 1)
        self.assertEqual(normalized[0]["device"]["serial"], "PM-GOOD-001")

    def test_build_diagnostics_export_contains_service_and_health_bundle(self) -> None:
        sample = {
            "timestamp": "2026-03-25T18:00:00+08:00",
            "source": {"mode": "bridge_serial", "status": "connected"},
            "device": {
                "serial": "PM-DIAG-001",
                "battery_pct": 19,
                "temperature_c": 53.1,
                "firmware": "v2.1.0",
            },
            "ride": {"power_w": 280, "cadence_rpm": 90, "crank_revs": 410, "packet_age_ms": 1420},
        }
        preview_server.write_json(
            preview_server.LIVE_FILE,
            sample,
        )

        exported = preview_server.build_diagnostics_export(limit=100)

        self.assertIn("generated_at", exported)
        self.assertEqual(exported["live"]["device"]["serial"], "PM-DIAG-001")
        self.assertTrue(exported["health"]["has_live_file"])
        self.assertGreaterEqual(exported["health"]["total_rows"], 0)
        self.assertIn("diagnostics", exported["service"])
        self.assertIn("queue", exported["service"])
        self.assertIn("alerts", exported)
        self.assertIn("analytics", exported)
        self.assertIn("history_sessions", exported)

    def test_summarize_history_batch_separates_device_provenance_by_import_source_file(self) -> None:
        summary = preview_server.summarize_history_batch(
            {
                "batch_id": "archived-mixed-20260325",
                "captured_at": "2026-03-25T17:30:00+08:00",
                "source": {
                    "kind": "firmware_export",
                    "name": "Mixed Export",
                },
                "items": [
                    {
                        "recorded_at": "2026-03-25T17:00:00+08:00",
                        "source_mode": "firmware_csv",
                        "source_status": "imported",
                        "session_label": "Warmup",
                        "firmware": "v3.0.0-commercial",
                        "import_source_file": "exports/bench-alpha.ndjson",
                        "power_w": 220,
                        "cadence_rpm": 86,
                        "crank_revs": 100,
                    },
                    {
                        "recorded_at": "2026-03-25T17:05:00+08:00",
                        "source_mode": "firmware_csv",
                        "source_status": "imported",
                        "session_label": "Warmup",
                        "firmware": "v3.0.0-commercial",
                        "import_source_file": "exports/bench-beta.ndjson",
                        "power_w": 228,
                        "cadence_rpm": 88,
                        "crank_revs": 108,
                    },
                ],
            }
        )["summary"]

        self.assertEqual(summary["device_provenance_count"], 2)
        self.assertEqual(
            {item["identity_source"] for item in summary["device_provenance"]},
            {"import_source_file+batch_id"},
        )
        self.assertEqual(
            {item["latest_import_source_file"] for item in summary["device_provenance"]},
            {"exports/bench-alpha.ndjson", "exports/bench-beta.ndjson"},
        )

    def test_ingest_history_payload_preserves_top_level_import_metadata_in_by_serial_summary(self) -> None:
        summary = preview_server.ingest_history_payload(
            {
                "batch_id": "serial-batch-20260325",
                "captured_at": "2026-03-25T18:00:00+08:00",
                "source": {
                    "kind": "firmware_export",
                    "name": "Serial Metadata Export",
                    "file": "exports/pm-serial-001.ndjson",
                },
                "items": [
                    {
                        "recorded_at": "2026-03-25T17:00:00+08:00",
                        "source_mode": "firmware_csv",
                        "source_status": "imported",
                        "serial": "PM-SERIAL-001",
                        "device_name": "Bench Serial",
                        "firmware": "v3.0.0-commercial",
                        "session_label": "Warmup",
                        "power_w": 220,
                        "cadence_rpm": 86,
                        "crank_revs": 100,
                    }
                ],
            }
        )

        serial_summary = summary["by_serial"]["PM-SERIAL-001"]
        stored_summary = preview_server.load_history_import_summary(serial="PM-SERIAL-001")

        self.assertEqual(serial_summary["batch_id"], "serial-batch-20260325")
        self.assertEqual(serial_summary["source_kind"], "firmware_export")
        self.assertEqual(serial_summary["source_name"], "Serial Metadata Export")
        self.assertEqual(serial_summary["source_file"], "exports/pm-serial-001.ndjson")
        self.assertEqual(serial_summary["device_provenance_count"], 1)
        self.assertEqual(serial_summary["device_provenance"][0]["latest_import_batch_id"], "serial-batch-20260325")
        self.assertEqual(serial_summary["device_provenance"][0]["latest_import_source_file"], "exports/pm-serial-001.ndjson")
        self.assertEqual(stored_summary["batch_id"], "serial-batch-20260325")
        self.assertEqual(stored_summary["source_file"], "exports/pm-serial-001.ndjson")

    def test_import_summary_prefers_marker_count_when_explicit_ids_are_partial(self) -> None:
        preview_server.ingest_history_payload(
            {
                "batch_id": "archived-partial-session-20260325",
                "captured_at": "2026-03-25T17:30:00+08:00",
                "source": {"kind": "firmware_export", "name": "Partial Session Export"},
                "items": [
                    {
                        "recorded_at": "2026-03-25T17:00:00+08:00",
                        "source_mode": "firmware_csv",
                        "source_status": "imported",
                        "serial": "PM-PARTIAL-001",
                        "session_label": "Warmup",
                        "firmware": "v3.0.0-commercial",
                        "import_source_file": "exports/partial-session.ndjson",
                        "power_w": 220,
                        "cadence_rpm": 86,
                        "crank_revs": 100,
                    },
                    {
                        "recorded_at": "2026-03-25T17:05:00+08:00",
                        "source_mode": "firmware_csv",
                        "source_status": "imported",
                        "serial": "PM-PARTIAL-001",
                        "session_key": "fw-history-002",
                        "session_label": "Tempo",
                        "firmware": "v3.0.0-commercial",
                        "import_source_file": "exports/partial-session.ndjson",
                        "power_w": 228,
                        "cadence_rpm": 88,
                        "crank_revs": 108,
                    },
                ],
            }
        )

        diagnostics = preview_server.build_diagnostics_export(limit=100, serial="PM-PARTIAL-001")
        registry = preview_server.build_device_history_registry(limit=100, recent_limit=10)
        device = next(item for item in registry["items"] if item["serial"] == "PM-PARTIAL-001")

        self.assertEqual(diagnostics["history_import_summary"]["explicit_session_count"], 1)
        self.assertEqual(diagnostics["history_import_summary"]["session_marker_count"], 2)
        self.assertEqual(device["latest_import_session_count"], 2)
        import_detail = next(
            item["detail"] for item in diagnostics["service"]["diagnostics"] if item["label"] == "导入摘要"
        )
        self.assertIn("会话 2", import_detail)

    def test_device_registry_assigns_identity_export_urls_for_imported_rows_without_serial(self) -> None:
        preview_server.ingest_history_payload(
            {
                "batch_id": "archived-mixed-20260325",
                "captured_at": "2026-03-25T17:30:00+08:00",
                "source": {"kind": "firmware_export", "name": "Mixed Export"},
                "items": [
                    {
                        "recorded_at": "2026-03-25T17:00:00+08:00",
                        "source_mode": "firmware_csv",
                        "source_status": "imported",
                        "session_label": "Warmup",
                        "firmware": "v3.0.0-commercial",
                        "import_source_file": "exports/bench-alpha.ndjson",
                        "power_w": 220,
                        "cadence_rpm": 86,
                        "crank_revs": 100,
                    },
                    {
                        "recorded_at": "2026-03-25T17:05:00+08:00",
                        "source_mode": "firmware_csv",
                        "source_status": "imported",
                        "session_label": "Warmup",
                        "firmware": "v3.0.0-commercial",
                        "import_source_file": "exports/bench-beta.ndjson",
                        "power_w": 228,
                        "cadence_rpm": 88,
                        "crank_revs": 108,
                    },
                ],
            }
        )

        registry = preview_server.build_device_history_registry(limit=100, recent_limit=10)

        self.assertEqual(registry["summary"]["total"], 2)
        self.assertTrue(all(item["identity_key"] for item in registry["items"]))
        self.assertTrue(all("identity=" in item["export_urls"]["diagnostics_json"] for item in registry["items"]))

    def test_device_registry_attaches_import_provenance_for_identity_only_archived_devices(self) -> None:
        preview_server.ingest_history_payload(
            {
                "batch_id": "archived-mixed-20260325",
                "captured_at": "2026-03-25T17:30:00+08:00",
                "source": {"kind": "firmware_export", "name": "Mixed Export"},
                "items": [
                    {
                        "recorded_at": "2026-03-25T17:00:00+08:00",
                        "source_mode": "firmware_csv",
                        "source_status": "imported",
                        "session_label": "Warmup",
                        "firmware": "v3.0.0-commercial",
                        "import_source_file": "exports/bench-alpha.ndjson",
                        "power_w": 220,
                        "cadence_rpm": 86,
                        "crank_revs": 100,
                    }
                ],
            }
        )

        registry = preview_server.build_device_history_registry(limit=100, recent_limit=10)
        item = registry["items"][0]

        self.assertEqual(item["identity_key"], "source-file:exports/bench-alpha.ndjson|batch:archived-mixed-20260325")
        self.assertEqual(item["latest_import_source_name"], "Mixed Export")
        self.assertEqual(item["latest_import_source_kind"], "firmware_export")
        self.assertEqual(item["latest_import_source_file"], "exports/bench-alpha.ndjson")
        self.assertEqual(item["latest_import_batch_id"], "archived-mixed-20260325")
        self.assertEqual(item["latest_import_captured_at"], "2026-03-25T17:30:00+08:00")
        self.assertEqual(item["latest_import_session_count"], 1)
        self.assertEqual(item["latest_import_missing_serial_rows"], 1)

    def test_identity_filter_scopes_history_exports_and_diagnostics_without_serial(self) -> None:
        preview_server.ingest_history_payload(
            {
                "batch_id": "archived-mixed-20260325",
                "captured_at": "2026-03-25T17:30:00+08:00",
                "source": {"kind": "firmware_export", "name": "Mixed Export"},
                "items": [
                    {
                        "recorded_at": "2026-03-25T17:00:00+08:00",
                        "source_mode": "firmware_csv",
                        "source_status": "imported",
                        "session_label": "Warmup",
                        "firmware": "v3.0.0-commercial",
                        "import_source_file": "exports/bench-alpha.ndjson",
                        "power_w": 220,
                        "cadence_rpm": 86,
                        "crank_revs": 100,
                    },
                    {
                        "recorded_at": "2026-03-25T17:05:00+08:00",
                        "source_mode": "firmware_csv",
                        "source_status": "imported",
                        "session_label": "Warmup",
                        "firmware": "v3.0.0-commercial",
                        "import_source_file": "exports/bench-beta.ndjson",
                        "power_w": 228,
                        "cadence_rpm": 88,
                        "crank_revs": 108,
                    },
                ],
            }
        )
        registry = preview_server.build_device_history_registry(limit=100, recent_limit=10)
        alpha_item = next(
            item
            for item in registry["items"]
            if item["identity_key"] == "source-file:exports/bench-alpha.ndjson|batch:archived-mixed-20260325"
        )

        csv_output = preview_server.export_history_csv(identity=alpha_item["identity_key"])
        rows = list(csv.DictReader(StringIO(csv_output.lstrip("\ufeff"))))
        diagnostics = preview_server.build_diagnostics_export(limit=100, identity=alpha_item["identity_key"])

        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["import_source_file"], "exports/bench-alpha.ndjson")
        self.assertEqual(diagnostics["identity_filter"], alpha_item["identity_key"])
        self.assertEqual(diagnostics["history_recent"]["summary"]["total_rows"], 1)
        self.assertEqual(diagnostics["history_import_summary"]["identity_filter"], alpha_item["identity_key"])
        self.assertEqual(diagnostics["history_import_summary"]["source_kind"], "firmware_export")
        self.assertEqual(diagnostics["history_import_summary"]["source_name"], "Mixed Export")
        self.assertEqual(diagnostics["history_import_summary"]["source_file"], "exports/bench-alpha.ndjson")
        self.assertEqual(diagnostics["history_import_summary"]["batch_id"], "archived-mixed-20260325")
        self.assertEqual(diagnostics["history_import_summary"]["captured_at"], "2026-03-25T17:30:00+08:00")
        self.assertEqual(diagnostics["service"]["ingest"]["import_summary"]["identity_filter"], alpha_item["identity_key"])
        self.assertEqual(diagnostics["service"]["ingest"]["import_summary"]["source_file"], "exports/bench-alpha.ndjson")
        self.assertEqual(diagnostics["devices"]["summary"]["total"], 1)

    def test_device_registry_export_urls_encode_identity_filter_values(self) -> None:
        preview_server.ingest_history_payload(
            {
                "batch_id": "archived-encoded-20260325",
                "captured_at": "2026-03-25T17:30:00+08:00",
                "source": {"kind": "firmware_export", "name": "Encoded Export"},
                "items": [
                    {
                        "recorded_at": "2026-03-25T17:00:00+08:00",
                        "source_mode": "firmware_csv",
                        "source_status": "imported",
                        "session_label": "Warmup & Build",
                        "firmware": "v3.0.0-commercial",
                        "import_source_file": "exports/Bench Alpha & Beta #1.ndjson",
                        "power_w": 220,
                        "cadence_rpm": 86,
                        "crank_revs": 100,
                    }
                ],
            }
        )

        registry = preview_server.build_device_history_registry(limit=100, recent_limit=10)
        item = registry["items"][0]

        self.assertEqual(
            item["identity_key"],
            "source-file:exports/bench alpha & beta #1.ndjson|batch:archived-encoded-20260325",
        )
        self.assertEqual(
            item["export_urls"]["diagnostics_json"],
            "/api/export/diagnostics.json?identity=source-file%3Aexports%2Fbench+alpha+%26+beta+%231.ndjson%7Cbatch%3Aarchived-encoded-20260325",
        )
        self.assertEqual(
            item["export_urls"]["snapshots_csv"],
            "/api/export/snapshots.csv?identity=source-file%3Aexports%2Fbench+alpha+%26+beta+%231.ndjson%7Cbatch%3Aarchived-encoded-20260325",
        )

    def test_named_history_only_devices_use_import_source_identity_before_device_name(self) -> None:
        preview_server.ingest_history_payload(
            {
                "batch_id": "archived-named-20260325",
                "captured_at": "2026-03-25T17:30:00+08:00",
                "source": {"kind": "firmware_export", "name": "Named Export"},
                "items": [
                    {
                        "recorded_at": "2026-03-25T17:00:00+08:00",
                        "source_mode": "firmware_csv",
                        "source_status": "imported",
                        "device_name": "Bench Archive",
                        "session_label": "Warmup",
                        "firmware": "v3.0.0-commercial",
                        "import_source_file": "exports/bench-alpha.ndjson",
                        "power_w": 220,
                        "cadence_rpm": 86,
                        "crank_revs": 100,
                    },
                    {
                        "recorded_at": "2026-03-25T17:05:00+08:00",
                        "source_mode": "firmware_csv",
                        "source_status": "imported",
                        "device_name": "Bench Archive",
                        "session_label": "Warmup",
                        "firmware": "v3.0.0-commercial",
                        "import_source_file": "exports/bench-beta.ndjson",
                        "power_w": 228,
                        "cadence_rpm": 88,
                        "crank_revs": 108,
                    },
                ],
            }
        )

        registry = preview_server.build_device_history_registry(limit=100, recent_limit=10)

        self.assertEqual(registry["summary"]["total"], 2)
        self.assertEqual(
            {item["identity_key"] for item in registry["items"]},
            {
                "source-file:exports/bench-alpha.ndjson|batch:archived-named-20260325",
                "source-file:exports/bench-beta.ndjson|batch:archived-named-20260325",
            },
        )
        self.assertTrue(all(item["identity_source"] == "import_source_file+batch_id" for item in registry["items"]))

    def test_identity_filter_keeps_named_history_only_imports_separate(self) -> None:
        preview_server.ingest_history_payload(
            {
                "batch_id": "archived-named-20260325",
                "captured_at": "2026-03-25T17:30:00+08:00",
                "source": {"kind": "firmware_export", "name": "Named Export"},
                "items": [
                    {
                        "recorded_at": "2026-03-25T17:00:00+08:00",
                        "source_mode": "firmware_csv",
                        "source_status": "imported",
                        "device_name": "Bench Archive",
                        "session_label": "Warmup",
                        "firmware": "v3.0.0-commercial",
                        "import_source_file": "exports/bench-alpha.ndjson",
                        "power_w": 220,
                        "cadence_rpm": 86,
                        "crank_revs": 100,
                    },
                    {
                        "recorded_at": "2026-03-25T17:05:00+08:00",
                        "source_mode": "firmware_csv",
                        "source_status": "imported",
                        "device_name": "Bench Archive",
                        "session_label": "Warmup",
                        "firmware": "v3.0.0-commercial",
                        "import_source_file": "exports/bench-beta.ndjson",
                        "power_w": 228,
                        "cadence_rpm": 88,
                        "crank_revs": 108,
                    },
                ],
            }
        )

        diagnostics = preview_server.build_diagnostics_export(
            limit=100,
            identity="source-file:exports/bench-alpha.ndjson",
        )

        self.assertEqual(diagnostics["devices"]["summary"]["total"], 1)
        self.assertEqual(diagnostics["history_recent"]["summary"]["total_rows"], 1)
        self.assertEqual(diagnostics["history_import_summary"]["source_file"], "exports/bench-alpha.ndjson")

    def test_identity_filter_separates_reused_import_source_paths_by_batch_id(self) -> None:
        preview_server.ingest_history_payload(
            {
                "batch_id": "repeat-path-20260325-a",
                "captured_at": "2026-03-25T17:30:00+08:00",
                "source": {"kind": "firmware_export", "name": "Repeated Path Export A"},
                "items": [
                    {
                        "recorded_at": "2026-03-25T17:00:00+08:00",
                        "source_mode": "firmware_csv",
                        "source_status": "imported",
                        "device_name": "Bench Archive",
                        "session_label": "Warmup",
                        "firmware": "v3.0.0-commercial",
                        "import_source_file": "exports/latest.ndjson",
                        "power_w": 220,
                        "cadence_rpm": 86,
                        "crank_revs": 100,
                    }
                ],
            }
        )
        preview_server.ingest_history_payload(
            {
                "batch_id": "repeat-path-20260326-b",
                "captured_at": "2026-03-26T17:30:00+08:00",
                "source": {"kind": "firmware_export", "name": "Repeated Path Export B"},
                "items": [
                    {
                        "recorded_at": "2026-03-26T17:05:00+08:00",
                        "source_mode": "firmware_csv",
                        "source_status": "imported",
                        "device_name": "Bench Archive",
                        "session_label": "Tempo",
                        "firmware": "v3.0.1-commercial",
                        "import_source_file": "exports/latest.ndjson",
                        "power_w": 228,
                        "cadence_rpm": 88,
                        "crank_revs": 108,
                    }
                ],
            }
        )

        registry = preview_server.build_device_history_registry(limit=100, recent_limit=10)

        self.assertEqual(
            {item["identity_key"] for item in registry["items"]},
            {
                "source-file:exports/latest.ndjson|batch:repeat-path-20260325-a",
                "source-file:exports/latest.ndjson|batch:repeat-path-20260326-b",
            },
        )
        self.assertEqual(
            {item["identity_source"] for item in registry["items"]},
            {"import_source_file+batch_id"},
        )

        diagnostics = preview_server.build_diagnostics_export(
            limit=100,
            identity="source-file:exports/latest.ndjson|batch:repeat-path-20260325-a",
        )

        self.assertEqual(diagnostics["devices"]["summary"]["total"], 1)
        self.assertEqual(diagnostics["history_recent"]["summary"]["total_rows"], 1)
        self.assertEqual(diagnostics["history_import_summary"]["batch_id"], "repeat-path-20260325-a")
        self.assertEqual(diagnostics["history_import_summary"]["source_file"], "exports/latest.ndjson")

    def test_history_analytics_counts_history_only_identity_devices_without_serial(self) -> None:
        preview_server.ingest_history_payload(
            {
                "batch_id": "archived-analytics-20260325",
                "captured_at": "2026-03-25T17:30:00+08:00",
                "source": {"kind": "firmware_export", "name": "Analytics Export"},
                "items": [
                    {
                        "recorded_at": "2026-03-25T17:00:00+08:00",
                        "source_mode": "firmware_csv",
                        "source_status": "imported",
                        "session_label": "Warmup",
                        "firmware": "v3.0.0-commercial",
                        "import_source_file": "exports/bench-alpha.ndjson",
                        "power_w": 220,
                        "cadence_rpm": 86,
                        "crank_revs": 100,
                    }
                ],
            }
        )

        analytics = preview_server.build_history_analytics(limit=100)

        self.assertEqual(analytics["summary"]["unique_devices"], 1)
        self.assertEqual(analytics["summary"]["imported_devices"], 1)
        self.assertEqual(analytics["summary"]["realtime_devices"], 0)
        self.assertEqual(analytics["highlights"][3]["detail"], "覆盖 1 台设备，活跃样本占比 100%。")

    def test_load_app_payload_hides_unrelated_live_stream_for_history_only_identity_filter(self) -> None:
        preview_server.write_json(
            preview_server.LIVE_FILE,
            {
                "timestamp": "2026-03-25T18:10:00+08:00",
                "source": {"mode": "bridge_serial", "status": "connected"},
                "device": {"serial": "PM-LIVE-001", "name": "Live Meter", "firmware": "v3.1.0-commercial"},
                "ride": {"power_w": 286, "cadence_rpm": 91, "crank_revs": 510, "packet_age_ms": 180},
            },
        )
        preview_server.ingest_history_payload(
            {
                "batch_id": "archived-mixed-20260325",
                "captured_at": "2026-03-25T17:30:00+08:00",
                "source": {"kind": "firmware_export", "name": "Mixed Export"},
                "items": [
                    {
                        "recorded_at": "2026-03-25T17:00:00+08:00",
                        "source_mode": "firmware_csv",
                        "source_status": "imported",
                        "session_label": "Warmup",
                        "firmware": "v3.0.0-commercial",
                        "import_source_file": "exports/bench-alpha.ndjson",
                        "power_w": 220,
                        "cadence_rpm": 86,
                        "crank_revs": 100,
                    }
                ],
            }
        )

        payload = preview_server.load_app_payload(identity="source-file:exports/bench-alpha.ndjson", persist_history=False)

        self.assertEqual(payload["identity_filter"], "source-file:exports/bench-alpha.ndjson")
        self.assertEqual(payload["live"], {})
        self.assertEqual(payload["devices"]["summary"]["total"], 1)
        self.assertEqual(
            payload["devices"]["items"][0]["identity_key"],
            "source-file:exports/bench-alpha.ndjson|batch:archived-mixed-20260325",
        )
        self.assertEqual(payload["devices"]["items"][0]["realtime_rows"], 0)


if __name__ == "__main__":
    unittest.main()
