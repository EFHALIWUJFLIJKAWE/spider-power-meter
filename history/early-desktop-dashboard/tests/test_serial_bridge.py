from __future__ import annotations

import argparse
import unittest
from unittest import mock

import serial_bridge


class SerialBridgeTests(unittest.TestCase):
    def setUp(self) -> None:
        self.args = argparse.Namespace(
            device_name="Cycle Power Meter",
            firmware="bridge-live",
            crank_radius_m=0.1725,
            serial_id="PM-TEST-001",
            history_start="2026-03-26T09:00:00+08:00",
            history_source_mode="firmware_csv",
        )
        self.state = serial_bridge.BridgeState()

    def test_firmware_monitor_line_is_normalized(self) -> None:
        self.assertFalse(
            serial_bridge.parse_firmware_line(
                "Firmware: v1.2.3-commercial",
                self.args,
                self.state,
            )
        )
        self.assertFalse(
            serial_bridge.parse_firmware_line(
                "Device serial: PM-REAL-009",
                self.args,
                self.state,
            )
        )
        self.assertFalse(
            serial_bridge.parse_firmware_line(
                "Device name: Lab Meter A",
                self.args,
                self.state,
            )
        )
        self.assertFalse(
            serial_bridge.parse_firmware_line(
                "TX power: -4 dBm",
                self.args,
                self.state,
            )
        )
        self.assertFalse(
            serial_bridge.parse_firmware_line(
                "Runtime hours est: 18.5 h",
                self.args,
                self.state,
            )
        )
        self.assertFalse(
            serial_bridge.parse_firmware_line(
                "        Temperature: 28.6 Celsius",
                self.args,
                self.state,
            )
        )
        self.assertFalse(
            serial_bridge.parse_firmware_line(
                "      Battery level: 86%  (4.021V)",
                self.args,
                self.state,
            )
        )

        payload = serial_bridge.parse_firmware_line(
            "185N, 1.52m/s, 282W, -1/-16, 1249, 1/1",
            self.args,
            self.state,
        )
        self.assertIsInstance(payload, dict)
        self.assertEqual(payload["device"]["battery_pct"], 86.0)
        self.assertEqual(payload["device"]["battery_voltage_v"], 4.021)
        self.assertEqual(payload["device"]["temperature_c"], 28.6)
        self.assertEqual(payload["device"]["name"], "Lab Meter A")
        self.assertEqual(payload["device"]["firmware"], "v1.2.3-commercial")
        self.assertEqual(payload["device"]["serial"], "PM-REAL-009")
        self.assertEqual(payload["device"]["tx_power_dbm"], -4.0)
        self.assertEqual(payload["device"]["runtime_hours_est"], 18.5)
        self.assertEqual(payload["ride"]["power_w"], 282.0)
        self.assertEqual(payload["ride"]["crank_revs"], 1249)
        self.assertGreater(payload["ride"]["cadence_rpm"], 40.0)
        self.assertEqual(payload["quality"]["temperature_compensation"], "pending")

    def test_stop_line_is_normalized(self) -> None:
        payload = serial_bridge.parse_firmware_line(
            "102.0N * 0.82m/s = 0W (Z=2/-18, STOP)",
            self.args,
            self.state,
        )
        self.assertIsInstance(payload, dict)
        self.assertEqual(payload["ride"]["power_w"], 0.0)
        self.assertEqual(payload["ride"]["cadence_rpm"], 0.0)
        self.assertEqual(payload["ride"]["speed_kph"], 0.0)
        self.assertEqual(payload["ride"]["signal_quality"], "good")
        self.assertIsNone(payload["device"]["battery_pct"])
        self.assertIsNone(payload["device"]["temperature_c"])
        self.assertIsNone(payload["device"]["zero_offset_counts"])

    def test_stop_line_history_rows_stay_idle_in_sessions(self) -> None:
        items = serial_bridge.parse_firmware_history(
            [
                "Session start: Cooldown",
                "12, 670, 310, 92, 196",
                "102.0N * 0.82m/s = 0W (Z=2/-18, STOP)",
                "Session end: Cooldown",
            ],
            self.args,
            self.state,
        )

        self.assertEqual(len(items), 1)

        stop_payload = serial_bridge.parse_firmware_line(
            "102.0N * 0.82m/s = 0W (Z=2/-18, STOP)",
            self.args,
            self.state,
        )
        self.assertIsInstance(stop_payload, dict)
        self.assertEqual(stop_payload["ride"]["cadence_rpm"], 0.0)
        self.assertEqual(stop_payload["ride"]["speed_kph"], 0.0)

    def test_offset_and_multiplier_upgrade_quality_fields(self) -> None:
        self.assertFalse(
            serial_bridge.parse_firmware_line(
                "Load offset cal: 11",
                self.args,
                self.state,
            )
        )
        self.assertFalse(
            serial_bridge.parse_firmware_line(
                "Load multiplier cal: 2.50",
                self.args,
                self.state,
            )
        )
        self.assertFalse(
            serial_bridge.parse_firmware_line(
                "Temperature: 31.4 Celsius",
                self.args,
                self.state,
            )
        )

        payload = serial_bridge.parse_firmware_line(
            "12, 670, 310, 92, 196",
            self.args,
            self.state,
        )

        self.assertIsInstance(payload, dict)
        self.assertEqual(payload["device"]["zero_offset_counts"], 11)
        self.assertEqual(payload["quality"]["temperature_compensation"], "ready")
        self.assertEqual(payload["quality"]["power_model"], "strain_multiplier")

    def test_normalize_live_accepts_extended_shorthand_aliases(self) -> None:
        payload = serial_bridge.normalize_live(
            {
                "timestamp": "2026-03-25T13:18:00+08:00",
                "device_name": "Bench Meter",
                "firmware": "v2.0.0",
                "battery": 72.5,
                "voltage": 3.97,
                "temperature": 29.4,
                "zero_offset_counts": 14,
                "tx_power": -2,
                "runtime_hours": 23.5,
                "serial": "PM-ALIAS-002",
                "power": 288,
                "cadence": 91,
                "torque": 43.5,
                "speed": 33.4,
                "crank_revs": 1440,
                "packet_age": 240,
                "quality_status": "excellent",
                "source_mode": "bridge_http",
                "source_status": "degraded",
                "sample_rate": 10,
                "imu_sync": "locked",
                "temperature_compensation": "ready",
                "cadence_reference": "fusion",
                "power_model": "dual_side",
            },
            self.args,
        )

        self.assertEqual(payload["source"]["mode"], "bridge_http")
        self.assertEqual(payload["source"]["status"], "degraded")
        self.assertEqual(payload["source"]["sample_rate_hz"], 10)
        self.assertEqual(payload["device"]["battery_voltage_v"], 3.97)
        self.assertEqual(payload["device"]["runtime_hours_est"], 23.5)
        self.assertEqual(payload["device"]["serial"], "PM-ALIAS-002")
        self.assertEqual(payload["ride"]["packet_age_ms"], 240)
        self.assertEqual(payload["ride"]["signal_quality"], "excellent")
        self.assertEqual(payload["quality"]["cadence_reference"], "fusion")
        self.assertEqual(payload["quality"]["power_model"], "dual_side")

    def test_normalize_live_preserves_explicit_session_metadata(self) -> None:
        payload = serial_bridge.normalize_live(
            {
                "timestamp": "2026-03-25T13:18:00+08:00",
                "source_mode": "bridge_http",
                "serial": "PM-SESSION-LIVE-001",
                "power": 301,
                "cadence": 94,
                "crank_revs": 1440,
                "session_key": "live-threshold-001",
                "session_label": "Threshold Set",
                "session_source": "head_unit",
            },
            self.args,
        )

        self.assertEqual(payload["session"]["key"], "live-threshold-001")
        self.assertEqual(payload["session"]["label"], "Threshold Set")
        self.assertEqual(payload["session"]["source"], "head_unit")
        self.assertIsNone(payload["device"]["battery_pct"])
        self.assertIsNone(payload["device"]["temperature_c"])
        self.assertIsNone(payload["device"]["zero_offset_counts"])

    def test_normalize_live_drops_placeholder_session_metadata(self) -> None:
        payload = serial_bridge.normalize_live(
            {
                "timestamp": "2026-03-25T13:18:00+08:00",
                "serial": "PM-SESSION-LIVE-NULL",
                "power": 301,
                "cadence": 94,
                "crank_revs": 1440,
                "session": {
                    "key": "unknown",
                    "label": "n/a",
                    "source": "head_unit",
                },
            },
            self.args,
        )

        self.assertIsNone(payload["session"]["key"])
        self.assertIsNone(payload["session"]["label"])
        self.assertEqual(payload["session"]["source"], "head_unit")

    def test_normalize_live_drops_placeholder_serial_metadata(self) -> None:
        args = argparse.Namespace(**{**vars(self.args), "serial_id": "unknown"})
        payload = serial_bridge.normalize_live(
            {
                "timestamp": "2026-03-25T13:18:00+08:00",
                "device": {
                    "name": "Bench Meter",
                    "firmware": "v3.1.0",
                    "serial": " unknown ",
                },
                "ride": {
                    "power_w": 255,
                    "cadence_rpm": 88,
                    "crank_revs": 1337,
                },
            },
            args,
        )

        self.assertIsNone(payload["device"]["serial"])

    def test_firmware_monitor_header_drops_placeholder_serial_metadata(self) -> None:
        args = argparse.Namespace(**{**vars(self.args), "serial_id": "unknown"})
        self.assertFalse(
            serial_bridge.parse_firmware_line(
                "Device serial: unknown",
                args,
                self.state,
            )
        )

        payload = serial_bridge.parse_firmware_line(
            "185N, 1.52m/s, 282W, -1/-16, 1249, 1/1",
            args,
            self.state,
        )

        self.assertIsInstance(payload, dict)
        self.assertIsNone(payload["device"]["serial"])

    def test_normalize_live_normalizes_numeric_session_key_and_trims_values(self) -> None:
        payload = serial_bridge.normalize_live(
            {
                "timestamp": "2026-03-25T13:18:00+08:00",
                "serial": "PM-SESSION-LIVE-002",
                "power": 301,
                "cadence": 94,
                "crank_revs": 1440,
                "session": {
                    "key": " 042 ",
                    "label": " Threshold Set ",
                    "source": " head_unit ",
                },
            },
            self.args,
        )

        self.assertEqual(payload["session"]["key"], "session-042")
        self.assertEqual(payload["session"]["label"], "Threshold Set")
        self.assertEqual(payload["session"]["source"], "head_unit")

    def test_normalize_live_preserves_missing_nested_device_metrics_as_none(self) -> None:
        payload = serial_bridge.normalize_live(
            {
                "timestamp": "2026-03-25T13:18:00+08:00",
                "device": {
                    "name": "Bench Meter",
                    "firmware": "v3.1.0",
                    "serial": "PM-NESTED-001",
                },
                "ride": {
                    "power_w": 255,
                    "cadence_rpm": 88,
                    "crank_revs": 1337,
                },
            },
            self.args,
        )

        self.assertEqual(payload["device"]["name"], "Bench Meter")
        self.assertEqual(payload["device"]["serial"], "PM-NESTED-001")
        self.assertIsNone(payload["device"]["battery_pct"])
        self.assertIsNone(payload["device"]["temperature_c"])
        self.assertIsNone(payload["device"]["zero_offset_counts"])

    def test_parse_firmware_history_builds_importable_snapshots(self) -> None:
        items = serial_bridge.parse_firmware_history(
            [
                "Firmware: v1.2.3-commercial",
                "Device serial: PM-REAL-009",
                "Device name: Lab Meter A",
                "Temperature: 31.4 Celsius",
                "Battery level: 78% (3.991V)",
                "Load offset cal: 11",
                "Load multiplier cal: 2.50",
                "12, 670, 310, 92, 196",
                "13, 640, 295, 89, 188",
            ],
            self.args,
            self.state,
        )

        self.assertEqual(len(items), 2)
        self.assertEqual(items[0]["recorded_at"], "2026-03-26T09:00:00.670+08:00")
        self.assertEqual(items[1]["recorded_at"], "2026-03-26T09:00:01.310+08:00")
        self.assertEqual(items[0]["source"]["mode"], "firmware_csv")
        self.assertEqual(items[0]["source"]["status"], "imported")
        self.assertEqual(items[0]["device"]["name"], "Lab Meter A")
        self.assertEqual(items[0]["device"]["firmware"], "v1.2.3-commercial")
        self.assertEqual(items[0]["device"]["serial"], "PM-REAL-009")
        self.assertEqual(items[0]["device"]["battery_pct"], 78.0)
        self.assertEqual(items[0]["device"]["temperature_c"], 31.4)
        self.assertEqual(items[0]["device"]["zero_offset_counts"], 11)
        self.assertEqual(items[0]["ride"]["power_w"], 310.0)
        self.assertEqual(items[1]["ride"]["crank_revs"], 13)
        self.assertGreater(items[0]["ride"]["torque_nm"], 0.0)

    def test_firmware_lines_accept_timestamp_and_log_level_prefixes(self) -> None:
        lines = [
            "[2026-03-26 09:00:00.000] INFO: Firmware: v1.2.3-commercial",
            "2026-03-26 09:00:00.050 WARN: Device serial: PM-REAL-LOG-001",
            "[09:00:00.070] DEBUG: Device name: Lab Meter Log",
            "INFO: Temperature: 30.1 Celsius",
            "WARN: Battery level: 77% (3.982V)",
            "DEBUG: Load offset cal: 15",
            "TRACE: Load multiplier cal: 2.65",
            "[09:00:01.100] INFO: 185N, 1.52m/s, 282W, -1/-16, 1249, 1/1",
        ]

        for line in lines[:-1]:
            self.assertFalse(serial_bridge.parse_firmware_line(line, self.args, self.state))

        payload = serial_bridge.parse_firmware_line(lines[-1], self.args, self.state)

        self.assertIsInstance(payload, dict)
        self.assertEqual(payload["device"]["name"], "Lab Meter Log")
        self.assertEqual(payload["device"]["firmware"], "v1.2.3-commercial")
        self.assertEqual(payload["device"]["serial"], "PM-REAL-LOG-001")
        self.assertEqual(payload["device"]["battery_pct"], 77.0)
        self.assertEqual(payload["device"]["temperature_c"], 30.1)
        self.assertEqual(payload["device"]["zero_offset_counts"], 15)
        self.assertEqual(payload["quality"]["power_model"], "strain_multiplier")
        self.assertEqual(payload["quality"]["cadence_reference"], "firmware_text")

    def test_parse_firmware_line_promotes_unlabeled_device_header(self) -> None:
        self.assertFalse(serial_bridge.parse_firmware_line("Power Cycle Meter", self.args, self.state))

        payload = serial_bridge.parse_firmware_line(
            "185N, 1.52m/s, 282W, -1/-16, 1249, 1/1",
            self.args,
            self.state,
        )

        self.assertIsInstance(payload, dict)
        self.assertEqual(payload["device"]["name"], "Power Cycle Meter")

    def test_parse_firmware_history_accepts_prefixed_session_rows(self) -> None:
        items = serial_bridge.parse_firmware_history(
            [
                "[2026-03-26 09:00:00.000] INFO: Firmware: v1.2.3-commercial",
                "2026-03-26 09:00:00.050 WARN: Device serial: PM-REAL-LOG-001",
                "[09:00:00.070] DEBUG: Device name: Lab Meter Log",
                "INFO: Temperature: 30.1 Celsius",
                "WARN: Battery level: 77% (3.982V)",
                "DEBUG: Load offset cal: 15",
                "TRACE: Load multiplier cal: 2.65",
                "[09:00:01.100] INFO: 12, 670, 310, 92, 196",
                "2026-03-26 09:00:01.900 DEBUG: 13, 640, 295, 89, 188",
            ],
            self.args,
            self.state,
        )

        self.assertEqual(len(items), 2)
        self.assertEqual(items[0]["device"]["name"], "Lab Meter Log")
        self.assertEqual(items[0]["device"]["serial"], "PM-REAL-LOG-001")
        self.assertEqual(items[0]["device"]["firmware"], "v1.2.3-commercial")
        self.assertEqual(items[0]["device"]["battery_pct"], 77.0)
        self.assertEqual(items[0]["device"]["temperature_c"], 30.1)
        self.assertEqual(items[0]["device"]["zero_offset_counts"], 15)
        self.assertEqual(items[0]["ride"]["power_w"], 310.0)
        self.assertEqual(items[0]["recorded_at"], "2026-03-26T09:00:01.100+08:00")
        self.assertEqual(items[1]["recorded_at"], "2026-03-26T09:00:01.900+08:00")
        self.assertEqual(items[1]["ride"]["crank_revs"], 13)
        self.assertEqual(items[0]["timestamp_source"], "prefixed")
        self.assertFalse(items[0]["timestamp_adjusted"])

    def test_parse_firmware_history_tracks_timestamp_source_and_adjustments(self) -> None:
        items = serial_bridge.parse_firmware_history(
            [
                "[2026-03-26 09:00:01.100] INFO: 12, 670, 310, 92, 196",
                "13, 640, 295, 89, 188",
                "[2026-03-26 09:00:01.200] INFO: 14, 500, 420, 104, 250",
            ],
            self.args,
            self.state,
        )

        self.assertEqual(len(items), 3)
        self.assertEqual(items[0]["timestamp_source"], "prefixed")
        self.assertFalse(items[0]["timestamp_adjusted"])
        self.assertEqual(items[1]["timestamp_source"], "rotation_ms")
        self.assertFalse(items[1]["timestamp_adjusted"])
        self.assertEqual(items[2]["timestamp_source"], "prefixed")
        self.assertTrue(items[2]["timestamp_adjusted"])
        self.assertEqual(items[2]["recorded_at"], "2026-03-26T09:00:01.810+08:00")

    def test_parse_prefixed_timestamp_rolls_time_only_logs_across_midnight(self) -> None:
        reference = serial_bridge.parse_history_start("2026-03-26T23:59:58+08:00")

        first = serial_bridge.parse_prefixed_timestamp("[23:59:59.800] INFO: sample", reference)
        second = serial_bridge.parse_prefixed_timestamp("[00:00:00.250] INFO: sample", first or reference)

        self.assertEqual(serial_bridge.iso_at(first, timespec="milliseconds"), "2026-03-26T23:59:59.800+08:00")
        self.assertEqual(serial_bridge.iso_at(second, timespec="milliseconds"), "2026-03-27T00:00:00.250+08:00")

    def test_parse_firmware_history_emits_session_metadata_from_markers(self) -> None:
        items = serial_bridge.parse_firmware_history(
            [
                "Session start: Warmup Block",
                "12, 670, 310, 92, 196",
                "13, 640, 295, 89, 188",
                "Session start: Sprint Block",
                "14, 500, 420, 104, 250",
            ],
            self.args,
            self.state,
        )

        self.assertEqual(len(items), 3)
        self.assertEqual(items[0]["session"]["label"], "Warmup Block")
        self.assertEqual(items[0]["session"]["source"], "firmware_marker")
        self.assertEqual(items[0]["session"]["key"], items[1]["session"]["key"])
        self.assertNotEqual(items[1]["session"]["key"], items[2]["session"]["key"])
        self.assertEqual(items[2]["session"]["label"], "Sprint Block")

    def test_live_payload_preserves_active_session_metadata_from_firmware_markers(self) -> None:
        self.assertFalse(
            serial_bridge.parse_firmware_line(
                "Session start: Threshold Build",
                self.args,
                self.state,
            )
        )

        payload = serial_bridge.parse_firmware_line(
            "185N, 1.52m/s, 282W, -1/-16, 1249, 1/1",
            self.args,
            self.state,
        )

        self.assertIsInstance(payload, dict)
        self.assertEqual(payload["session"]["label"], "Threshold Build")
        self.assertEqual(payload["session"]["source"], "firmware_marker")
        self.assertTrue(str(payload["session"]["key"]).startswith("history-001-threshold-build"))

    def test_live_payload_clears_session_after_matching_end_marker(self) -> None:
        self.assertFalse(
            serial_bridge.parse_firmware_line(
                "Session start: Threshold Build",
                self.args,
                self.state,
            )
        )
        self.assertFalse(
            serial_bridge.parse_firmware_line(
                "Session end: Threshold Build",
                self.args,
                self.state,
            )
        )

        payload = serial_bridge.parse_firmware_line(
            "185N, 1.52m/s, 282W, -1/-16, 1249, 1/1",
            self.args,
            self.state,
        )

        self.assertIsInstance(payload, dict)
        self.assertIsNone(payload["session"]["key"])
        self.assertIsNone(payload["session"]["label"])
        self.assertIsNone(payload["session"]["source"])

    def test_live_payload_clears_numeric_key_value_session_after_numbered_end_marker(self) -> None:
        self.assertFalse(
            serial_bridge.parse_firmware_line(
                "Session ID=042; Session label=Threshold Build",
                self.args,
                self.state,
            )
        )
        self.assertFalse(
            serial_bridge.parse_firmware_line(
                "Session end #042",
                self.args,
                self.state,
            )
        )

        payload = serial_bridge.parse_firmware_line(
            "185N, 1.52m/s, 282W, -1/-16, 1249, 1/1",
            self.args,
            self.state,
        )

        self.assertIsInstance(payload, dict)
        self.assertIsNone(payload["session"]["key"])
        self.assertIsNone(payload["session"]["label"])
        self.assertIsNone(payload["session"]["source"])

    def test_parse_firmware_history_accepts_hash_prefixed_numbered_session_markers(self) -> None:
        items = serial_bridge.parse_firmware_history(
            [
                "Lap #03 start: Sprint",
                "12, 670, 310, 92, 196",
                "Lap #03 end",
                "Lap #04: Cooldown",
                "13, 640, 295, 89, 188",
            ],
            self.args,
            self.state,
        )

        self.assertEqual(len(items), 2)
        self.assertEqual(items[0]["session"]["key"], "session-03")
        self.assertEqual(items[0]["session"]["label"], "Sprint")
        self.assertEqual(items[0]["session"]["source"], "firmware_marker")
        self.assertEqual(items[1]["session"]["key"], "session-04")
        self.assertEqual(items[1]["session"]["label"], "Cooldown")
        self.assertEqual(items[1]["session"]["source"], "firmware_marker")

    def test_parse_firmware_history_accepts_bare_numbered_session_markers(self) -> None:
        items = serial_bridge.parse_firmware_history(
            [
                "Lap 03 start: Sprint",
                "12, 670, 310, 92, 196",
                "Lap 03 end",
                "Block 04: Cooldown",
                "13, 640, 295, 89, 188",
            ],
            self.args,
            self.state,
        )

        self.assertEqual(len(items), 2)
        self.assertEqual(items[0]["session"]["key"], "session-03")
        self.assertEqual(items[0]["session"]["label"], "Sprint")
        self.assertEqual(items[0]["session"]["source"], "firmware_marker")
        self.assertEqual(items[1]["session"]["key"], "session-04")
        self.assertEqual(items[1]["session"]["label"], "Cooldown")
        self.assertEqual(items[1]["session"]["source"], "firmware_marker")

    def test_live_payload_clears_hash_prefixed_numbered_session_after_end_marker(self) -> None:
        self.assertFalse(
            serial_bridge.parse_firmware_line(
                "Lap #03 start: Sprint",
                self.args,
                self.state,
            )
        )
        self.assertFalse(
            serial_bridge.parse_firmware_line(
                "Lap #03 end",
                self.args,
                self.state,
            )
        )

        payload = serial_bridge.parse_firmware_line(
            "185N, 1.52m/s, 282W, -1/-16, 1249, 1/1",
            self.args,
            self.state,
        )

        self.assertIsInstance(payload, dict)
        self.assertIsNone(payload["session"]["key"])
        self.assertIsNone(payload["session"]["label"])
        self.assertIsNone(payload["session"]["source"])

    def test_live_payload_clears_bare_numbered_session_after_end_marker(self) -> None:
        self.assertFalse(
            serial_bridge.parse_firmware_line(
                "Lap 03 start: Sprint",
                self.args,
                self.state,
            )
        )
        self.assertFalse(
            serial_bridge.parse_firmware_line(
                "Lap 03 end",
                self.args,
                self.state,
            )
        )

        payload = serial_bridge.parse_firmware_line(
            "185N, 1.52m/s, 282W, -1/-16, 1249, 1/1",
            self.args,
            self.state,
        )

        self.assertIsInstance(payload, dict)
        self.assertIsNone(payload["session"]["key"])
        self.assertIsNone(payload["session"]["label"])
        self.assertIsNone(payload["session"]["source"])

    def test_parse_firmware_line_accepts_batt_and_temp_shorthand(self) -> None:
        self.assertFalse(serial_bridge.parse_firmware_line("Batt: 81%", self.args, self.state))
        self.assertFalse(serial_bridge.parse_firmware_line("Temp: 29.8C", self.args, self.state))

        payload = serial_bridge.parse_firmware_line(
            "185N, 1.52m/s, 282W, -1/-16, 1249, 1/1",
            self.args,
            self.state,
        )

        self.assertIsInstance(payload, dict)
        self.assertEqual(payload["device"]["battery_pct"], 81.0)
        self.assertEqual(payload["device"]["temperature_c"], 29.8)

    def test_key_value_telemetry_line_updates_metadata_and_live_payload(self) -> None:
        payload = serial_bridge.parse_firmware_line(
            (
                "Firmware=v3.0.1-commercial; Serial=PM-KV-001; Device name=Bench KV; "
                "Battery=82% (4.003V); Temperature=29.5C; Load offset=9; Load multiplier=2.75; "
                "TX power=-3 dBm; Runtime hours=41.5h; Power=318W; Cadence=96rpm; "
                "Speed=34.2kph; Crank revs=1550; Packet age=220ms; Signal quality=excellent"
            ),
            self.args,
            self.state,
        )

        self.assertIsInstance(payload, dict)
        self.assertEqual(payload["device"]["name"], "Bench KV")
        self.assertEqual(payload["device"]["firmware"], "v3.0.1-commercial")
        self.assertEqual(payload["device"]["serial"], "PM-KV-001")
        self.assertEqual(payload["device"]["battery_pct"], 82.0)
        self.assertEqual(payload["device"]["battery_voltage_v"], 4.003)
        self.assertEqual(payload["device"]["temperature_c"], 29.5)
        self.assertEqual(payload["device"]["zero_offset_counts"], 9)
        self.assertEqual(payload["device"]["tx_power_dbm"], -3.0)
        self.assertEqual(payload["device"]["runtime_hours_est"], 41.5)
        self.assertEqual(payload["ride"]["power_w"], 318.0)
        self.assertEqual(payload["ride"]["cadence_rpm"], 96.0)
        self.assertEqual(payload["ride"]["speed_kph"], 34.2)
        self.assertEqual(payload["ride"]["crank_revs"], 1550)
        self.assertEqual(payload["ride"]["packet_age_ms"], 220)
        self.assertEqual(payload["ride"]["signal_quality"], "excellent")
        self.assertEqual(payload["quality"]["power_model"], "strain_multiplier")
        self.assertEqual(payload["events"][0]["title"], "Labeled sample parsed")

    def test_parse_firmware_history_accepts_key_value_session_rows(self) -> None:
        items = serial_bridge.parse_firmware_history(
            [
                "Session start: Threshold Build",
                "Firmware=v3.0.1-commercial; Serial=PM-KV-001; Device name=Bench KV; Battery=82% (4.003V)",
                "Revs=12, Rotation_ms=670, Power=310W, Cadence=92rpm, Force=196N",
                "Revs=13, Rotation_ms=640, Power=295W, Cadence=89rpm, Force=188N",
            ],
            self.args,
            self.state,
        )

        self.assertEqual(len(items), 2)
        self.assertEqual(items[0]["device"]["name"], "Bench KV")
        self.assertEqual(items[0]["device"]["firmware"], "v3.0.1-commercial")
        self.assertEqual(items[0]["device"]["serial"], "PM-KV-001")
        self.assertEqual(items[0]["device"]["battery_pct"], 82.0)
        self.assertEqual(items[0]["session"]["label"], "Threshold Build")
        self.assertEqual(items[0]["ride"]["power_w"], 310.0)
        self.assertEqual(items[1]["ride"]["crank_revs"], 13)

    def test_live_key_value_samples_preserve_inline_sample_timestamps(self) -> None:
        first = serial_bridge.parse_firmware_line(
            "Timestamp=2026-03-26T09:00:02.500+08:00; Power=318W; Cadence=96rpm; Speed=34.2kph; Crank revs=1550",
            self.args,
            self.state,
        )
        second = serial_bridge.parse_firmware_line(
            "Logged at=09:00:03.200; Power=304W; Cadence=92rpm; Speed=33.1kph; Crank revs=1551",
            self.args,
            self.state,
        )

        self.assertIsInstance(first, dict)
        self.assertIsInstance(second, dict)
        self.assertEqual(first["timestamp"], "2026-03-26T09:00:02.500+08:00")
        self.assertEqual(second["timestamp"], "2026-03-26T09:00:03.200+08:00")
        self.assertEqual(second["ride"]["crank_revs"], 1551)

    def test_live_key_value_samples_accept_epoch_timestamp_aliases(self) -> None:
        first = serial_bridge.parse_firmware_line(
            "timestamp_ms=1774486801100; power_w=282W; cadence_rpm=91rpm; crank_revs=1602",
            self.args,
            self.state,
        )
        second = serial_bridge.parse_firmware_line(
            "logged_at_s=1774486802.25; power_w=279W; cadence_rpm=90rpm; crank_revs=1603",
            self.args,
            self.state,
        )

        self.assertIsInstance(first, dict)
        self.assertIsInstance(second, dict)
        self.assertEqual(first["timestamp"], "2026-03-26T09:00:01.100+08:00")
        self.assertEqual(second["timestamp"], "2026-03-26T09:00:02.250+08:00")
        self.assertEqual(second["ride"]["power_w"], 279.0)

    def test_parse_firmware_history_ignores_generic_csv_headers(self) -> None:
        items = serial_bridge.parse_firmware_history(
            [
                "Device serial: PM-CSV-HEADER-001",
                "revs, rotation_ms, power, cadence, force",
                "12, 670, 310, 92, 196",
                "force, mps, power, ztilt/zroll, totalCrankRevs, loadData/zrotData",
                "13, 640, 295, 89, 188",
            ],
            self.args,
            self.state,
        )

        self.assertEqual(len(items), 2)
        self.assertEqual(items[0]["ride"]["crank_revs"], 12)
        self.assertEqual(items[1]["ride"]["crank_revs"], 13)

    def test_parse_firmware_history_preserves_explicit_session_key(self) -> None:
        items = serial_bridge.parse_firmware_history(
            [
                "Device serial: PM-KV-SESSION-001",
                "Session ID=fw-history-042; Session label=Threshold Build",
                "Revs=12, Rotation_ms=670, Power=310W, Cadence=92rpm, Force=196N",
                "Revs=13, Rotation_ms=640, Power=295W, Cadence=89rpm, Force=188N",
            ],
            self.args,
            self.state,
        )

        self.assertEqual(len(items), 2)
        self.assertEqual(items[0]["session"]["key"], "fw-history-042")
        self.assertEqual(items[0]["session"]["label"], "Threshold Build")
        self.assertEqual(items[0]["session"]["source"], "firmware_marker")
        self.assertEqual(items[1]["session"]["key"], "fw-history-042")
        self.assertEqual(items[0]["device"]["serial"], "PM-KV-SESSION-001")

    def test_parse_firmware_history_normalizes_numeric_key_value_session_ids(self) -> None:
        items = serial_bridge.parse_firmware_history(
            [
                "Device serial: PM-KV-SESSION-042",
                "Session ID=042; Session label=Threshold Build",
                "Revs=12, Rotation_ms=670, Power=310W, Cadence=92rpm, Force=196N",
                "Session end #042",
                "Revs=13, Rotation_ms=640, Power=295W, Cadence=89rpm, Force=188N",
            ],
            self.args,
            self.state,
        )

        self.assertEqual(len(items), 2)
        self.assertEqual(items[0]["session"]["key"], "session-042")
        self.assertEqual(items[0]["session"]["label"], "Threshold Build")
        self.assertIsNone(items[1]["session"]["label"])
        self.assertNotEqual(items[0]["session"]["key"], items[1]["session"]["key"])

    def test_parse_firmware_history_ignores_placeholder_session_metadata(self) -> None:
        items = serial_bridge.parse_firmware_history(
            [
                "Device serial: PM-KV-SESSION-NULL",
                "Session ID=n/a; Session label=unknown",
                "Revs=12, Rotation_ms=670, Power=310W, Cadence=92rpm, Force=196N",
            ],
            self.args,
            self.state,
        )

        self.assertEqual(len(items), 1)
        self.assertTrue(str(items[0]["session"]["key"]).startswith("history-001-session-001"))
        self.assertIsNone(items[0]["session"]["label"])
        self.assertEqual(items[0]["session"]["source"], "bridge_sequence")

    def test_parse_firmware_history_accepts_numbered_session_markers(self) -> None:
        items = serial_bridge.parse_firmware_history(
            [
                "Device serial: PM-SESSION-042",
                "Session #042 - Threshold Build",
                "12, 670, 310, 92, 196",
                "Session end #042",
                "13, 640, 295, 89, 188",
            ],
            self.args,
            self.state,
        )

        self.assertEqual(len(items), 2)
        self.assertEqual(items[0]["session"]["key"], "session-042")
        self.assertEqual(items[0]["session"]["label"], "Threshold Build")
        self.assertEqual(items[0]["session"]["source"], "firmware_marker")
        self.assertNotEqual(items[0]["session"]["key"], items[1]["session"]["key"])
        self.assertIsNone(items[1]["session"]["label"])

    def test_parse_firmware_history_accepts_block_markers(self) -> None:
        items = serial_bridge.parse_firmware_history(
            [
                "Device serial: PM-BLOCK-002",
                "Block #2 - Threshold Build",
                "12, 670, 310, 92, 196",
                "Block end #2",
                "13, 640, 295, 89, 188",
            ],
            self.args,
            self.state,
        )

        self.assertEqual(len(items), 2)
        self.assertEqual(items[0]["session"]["key"], "session-2")
        self.assertEqual(items[0]["session"]["label"], "Threshold Build")
        self.assertEqual(items[0]["session"]["source"], "firmware_marker")
        self.assertNotEqual(items[0]["session"]["key"], items[1]["session"]["key"])

    def test_parse_firmware_history_uses_elapsed_time_for_unprefixed_rows(self) -> None:
        items = serial_bridge.parse_firmware_history(
            [
                "Elapsed: 00:00:02.500",
                "12, 670, 310, 92, 196",
                "Elapsed: 00:00:03.100",
                "13, 640, 295, 89, 188",
            ],
            self.args,
            self.state,
        )

        self.assertEqual(len(items), 2)
        self.assertEqual(items[0]["timestamp_source"], "elapsed_ms")
        self.assertEqual(items[0]["recorded_at"], "2026-03-26T09:00:02.500+08:00")
        self.assertEqual(items[1]["timestamp_source"], "elapsed_ms")
        self.assertEqual(items[1]["recorded_at"], "2026-03-26T09:00:03.100+08:00")

    def test_parse_firmware_history_accepts_numeric_elapsed_ms_aliases(self) -> None:
        items = serial_bridge.parse_firmware_history(
            [
                "elapsed_ms=2500; crank_revs=12; power_w=310W; cadence_rpm=92rpm; force_n=196N",
                "duration_ms=3100; crank_revs=13; power_w=295W; cadence_rpm=89rpm; force_n=188N",
            ],
            self.args,
            self.state,
        )

        self.assertEqual(len(items), 2)
        self.assertEqual(items[0]["timestamp_source"], "elapsed_ms")
        self.assertEqual(items[0]["recorded_at"], "2026-03-26T09:00:02.500+08:00")
        self.assertEqual(items[1]["timestamp_source"], "elapsed_ms")
        self.assertEqual(items[1]["recorded_at"], "2026-03-26T09:00:03.100+08:00")
        self.assertEqual(items[0]["ride"]["crank_revs"], 12)
        self.assertEqual(items[1]["ride"]["power_w"], 295.0)

    def test_parse_firmware_history_accepts_numeric_elapsed_second_aliases(self) -> None:
        items = serial_bridge.parse_firmware_history(
            [
                "elapsed_s=2.5; crank_revs=12; power_w=310W; cadence_rpm=92rpm; force_n=196N",
                "duration_sec=3.1; crank_revs=13; power_w=295W; cadence_rpm=89rpm; force_n=188N",
                "timer_seconds=4.25; crank_revs=14; power_w=302W; cadence_rpm=90rpm; force_n=190N",
            ],
            self.args,
            self.state,
        )

        self.assertEqual(len(items), 3)
        self.assertEqual(items[0]["timestamp_source"], "elapsed_ms")
        self.assertEqual(items[0]["recorded_at"], "2026-03-26T09:00:02.500+08:00")
        self.assertEqual(items[1]["timestamp_source"], "elapsed_ms")
        self.assertEqual(items[1]["recorded_at"], "2026-03-26T09:00:03.100+08:00")
        self.assertEqual(items[2]["timestamp_source"], "elapsed_ms")
        self.assertEqual(items[2]["recorded_at"], "2026-03-26T09:00:04.250+08:00")
        self.assertEqual(items[2]["ride"]["power_w"], 302.0)

    def test_numeric_elapsed_ms_reset_starts_new_implicit_session(self) -> None:
        items = serial_bridge.parse_firmware_history(
            [
                "session_label=Warmup",
                "elapsed_ms=2500; crank_revs=12; power_w=310W; cadence_rpm=92rpm; force_n=196N",
                "elapsed_ms=300; crank_revs=13; power_w=295W; cadence_rpm=89rpm; force_n=188N",
            ],
            self.args,
            self.state,
        )

        self.assertEqual(len(items), 2)
        self.assertEqual(items[0]["session"]["label"], "Warmup")
        self.assertEqual(items[0]["session"]["source"], "firmware_marker")
        self.assertIsNone(items[1]["session"]["label"])
        self.assertEqual(items[1]["session"]["source"], "elapsed_reset")
        self.assertEqual(items[1]["timestamp_source"], "elapsed_ms")
        self.assertEqual(items[1]["recorded_at"], "2026-03-26T09:00:00.300+08:00")

    def test_parse_firmware_history_starts_new_implicit_session_when_elapsed_resets(self) -> None:
        items = serial_bridge.parse_firmware_history(
            [
                "Device serial: PM-ELAPSED-RESET-001",
                "Elapsed: 00:00:02.500",
                "12, 670, 310, 92, 196",
                "Elapsed: 00:00:03.100",
                "13, 640, 295, 89, 188",
                "Elapsed: 00:00:00.400",
                "14, 620, 330, 95, 204",
            ],
            self.args,
            self.state,
        )

        self.assertEqual(len(items), 3)
        self.assertEqual(items[0]["session"]["source"], "bridge_sequence")
        self.assertEqual(items[1]["session"]["source"], "bridge_sequence")
        self.assertEqual(items[0]["session"]["key"], items[1]["session"]["key"])
        self.assertNotEqual(items[1]["session"]["key"], items[2]["session"]["key"])
        self.assertEqual(items[2]["session"]["source"], "elapsed_reset")
        self.assertEqual(items[2]["timestamp_source"], "elapsed_ms")
        self.assertEqual(items[2]["recorded_at"], "2026-03-26T09:00:00.400+08:00")

    def test_elapsed_reset_rebases_following_rotation_fallback_rows(self) -> None:
        items = serial_bridge.parse_firmware_history(
            [
                "Device serial: PM-ELAPSED-RESET-002",
                "Elapsed: 00:00:02.500",
                "12, 670, 310, 92, 196",
                "Elapsed: 00:00:03.100",
                "13, 640, 295, 89, 188",
                "Elapsed: 00:00:00.400",
                "14, 620, 330, 95, 204",
                "15, 600, 300, 90, 192",
            ],
            self.args,
            self.state,
        )

        self.assertEqual(len(items), 4)
        self.assertEqual(items[2]["recorded_at"], "2026-03-26T09:00:00.400+08:00")
        self.assertEqual(items[3]["session"]["source"], "elapsed_reset")
        self.assertEqual(items[3]["timestamp_source"], "rotation_ms")
        self.assertEqual(items[3]["recorded_at"], "2026-03-26T09:00:01.000+08:00")

    def test_elapsed_reset_clears_stale_explicit_session_when_firmware_omits_end_marker(self) -> None:
        items = serial_bridge.parse_firmware_history(
            [
                "Session start: Warmup",
                "Elapsed: 00:00:02.500",
                "12, 670, 310, 92, 196",
                "Elapsed: 00:00:00.300",
                "13, 640, 295, 89, 188",
            ],
            self.args,
            self.state,
        )

        self.assertEqual(len(items), 2)
        self.assertEqual(items[0]["session"]["label"], "Warmup")
        self.assertEqual(items[0]["session"]["source"], "firmware_marker")
        self.assertIsNone(items[1]["session"]["label"])
        self.assertEqual(items[1]["session"]["source"], "elapsed_reset")
        self.assertNotEqual(items[0]["session"]["key"], items[1]["session"]["key"])

    def test_parse_firmware_history_accepts_inline_timestamp_key_value_samples(self) -> None:
        items = serial_bridge.parse_firmware_history(
            [
                "Device serial: PM-KV-HISTORY-001",
                "Session ID=fw-history-043; Session label=Threshold Build",
                (
                    "Timestamp=2026-03-26T09:00:02.500+08:00; Firmware=v3.1.0-commercial; Device name=Bench KV; "
                    "Power=318W; Cadence=96rpm; Torque=43.2Nm; Speed=34.2kph; Crank revs=1550; "
                    "Packet age=220ms; Signal quality=excellent"
                ),
                (
                    "Time=09:00:03.200; Power=304W; Cadence=92rpm; Speed=33.1kph; Crank revs=1551; "
                    "Packet age=180ms; Signal quality=good"
                ),
            ],
            self.args,
            self.state,
        )

        self.assertEqual(len(items), 2)
        self.assertEqual(items[0]["recorded_at"], "2026-03-26T09:00:02.500+08:00")
        self.assertEqual(items[0]["timestamp_source"], "inline_timestamp")
        self.assertEqual(items[0]["device"]["name"], "Bench KV")
        self.assertEqual(items[0]["device"]["firmware"], "v3.1.0-commercial")
        self.assertEqual(items[0]["device"]["serial"], "PM-KV-HISTORY-001")
        self.assertEqual(items[0]["session"]["key"], "fw-history-043")
        self.assertEqual(items[1]["recorded_at"], "2026-03-26T09:00:03.200+08:00")
        self.assertEqual(items[1]["timestamp_source"], "inline_timestamp")
        self.assertEqual(items[1]["ride"]["crank_revs"], 1551)

    def test_parse_firmware_history_accepts_additional_inline_timestamp_aliases(self) -> None:
        items = serial_bridge.parse_firmware_history(
            [
                "Device serial: PM-KV-HISTORY-ALIAS-001",
                "Session ID=fw-history-044; Session label=Tempo Build",
                "Datetime=2026-03-26T09:00:04.500+08:00; Power=280W; Cadence=90rpm; Crank revs=1600",
                "Logged at=09:00:05.125; Power=276W; Cadence=88rpm; Crank revs=1601",
            ],
            self.args,
            self.state,
        )

        self.assertEqual(len(items), 2)
        self.assertEqual(items[0]["recorded_at"], "2026-03-26T09:00:04.500+08:00")
        self.assertEqual(items[1]["recorded_at"], "2026-03-26T09:00:05.125+08:00")
        self.assertEqual(items[0]["timestamp_source"], "inline_timestamp")
        self.assertEqual(items[1]["timestamp_source"], "inline_timestamp")
        self.assertEqual(items[1]["session"]["key"], "fw-history-044")

    def test_parse_key_value_pairs_keeps_comma_millisecond_timestamps_intact(self) -> None:
        values = serial_bridge.parse_key_value_pairs(
            "timestamp=2026-03-26T09:00:01,100+08:00; Revs=12; Rotation_ms=670; Power=310W; Cadence=92rpm"
        )

        self.assertEqual(values["sample_timestamp"], "2026-03-26T09:00:01,100+08:00")
        self.assertEqual(values["crank_revs"], "12")

    def test_parse_firmware_history_accepts_inline_timestamp_with_comma_milliseconds(self) -> None:
        items = serial_bridge.parse_firmware_history(
            [
                "timestamp=2026-03-26T09:00:01,100+08:00; Revs=12; Rotation_ms=670; Power=310W; Cadence=92rpm; Force=196N",
                "recorded_at=2026-03-26 09:00:01,900+08:00; Power=314W; Cadence=93rpm; Crank revs=13",
            ],
            self.args,
            self.state,
        )

        self.assertEqual(len(items), 2)
        self.assertEqual(items[0]["recorded_at"], "2026-03-26T09:00:01.100+08:00")
        self.assertEqual(items[1]["recorded_at"], "2026-03-26T09:00:01.900+08:00")
        self.assertEqual(items[0]["timestamp_source"], "inline_timestamp")
        self.assertEqual(items[1]["timestamp_source"], "inline_timestamp")

    def test_parse_firmware_history_accepts_underscored_inline_timestamp_aliases(self) -> None:
        items = serial_bridge.parse_firmware_history(
            [
                "Device serial: PM-KV-HISTORY-UNDERSCORE-001",
                "Session ID=fw-history-047; Session label=Steady Tempo",
                "sample_timestamp=2026-03-26T09:00:06.250+08:00; power_w=282W; cadence_rpm=91rpm; crank_revs=1602",
                "logged_at=09:00:06.900; power_w=279W; cadence_rpm=90rpm; crank_revs=1603",
            ],
            self.args,
            self.state,
        )

        self.assertEqual(len(items), 2)
        self.assertEqual(items[0]["recorded_at"], "2026-03-26T09:00:06.250+08:00")
        self.assertEqual(items[1]["recorded_at"], "2026-03-26T09:00:06.900+08:00")
        self.assertEqual(items[0]["timestamp_source"], "inline_timestamp")
        self.assertEqual(items[1]["timestamp_source"], "inline_timestamp")
        self.assertEqual(items[1]["session"]["key"], "fw-history-047")
        self.assertEqual(items[1]["ride"]["power_w"], 279.0)

    def test_parse_firmware_history_accepts_epoch_timestamp_aliases(self) -> None:
        items = serial_bridge.parse_firmware_history(
            [
                "Device serial: PM-KV-HISTORY-EPOCH-001",
                "Session ID=fw-history-049; Session label=Epoch Tempo",
                "timestamp_ms=1774486801100; power_w=282W; cadence_rpm=91rpm; crank_revs=1602",
                "logged_at_s=1774486802.25; power_w=279W; cadence_rpm=90rpm; crank_revs=1603",
            ],
            self.args,
            self.state,
        )

        self.assertEqual(len(items), 2)
        self.assertEqual(items[0]["recorded_at"], "2026-03-26T09:00:01.100+08:00")
        self.assertEqual(items[1]["recorded_at"], "2026-03-26T09:00:02.250+08:00")
        self.assertEqual(items[0]["timestamp_source"], "inline_timestamp")
        self.assertEqual(items[1]["timestamp_source"], "inline_timestamp")
        self.assertEqual(items[1]["session"]["key"], "fw-history-049")

    def test_key_value_session_end_closes_active_session(self) -> None:
        items = serial_bridge.parse_firmware_history(
            [
                "Device serial: PM-KV-END-001",
                "Session ID=fw-history-045; Session label=Tempo Build",
                "Time=09:00:02.000; Power=302W; Cadence=94rpm; Crank revs=1700",
                "Session ID=fw-history-045; Session complete=true",
                "Time=09:00:03.000; Power=240W; Cadence=80rpm; Crank revs=1701",
            ],
            self.args,
            self.state,
        )

        self.assertEqual(len(items), 2)
        self.assertEqual(items[0]["session"]["key"], "fw-history-045")
        self.assertEqual(items[0]["session"]["label"], "Tempo Build")
        self.assertIsNone(items[1]["session"]["label"])
        self.assertNotEqual(items[0]["session"]["key"], items[1]["session"]["key"])

    def test_underscored_session_complete_closes_active_session(self) -> None:
        items = serial_bridge.parse_firmware_history(
            [
                "Device serial: PM-KV-END-UNDERSCORE-001",
                "session_id=fw-history-048; session_label=Tempo Build",
                "time=09:00:02.000; power_w=302W; cadence_rpm=94rpm; crank_revs=1700",
                "session_id=fw-history-048; session_complete=true",
                "time=09:00:03.000; power_w=240W; cadence_rpm=80rpm; crank_revs=1701",
            ],
            self.args,
            self.state,
        )

        self.assertEqual(len(items), 2)
        self.assertEqual(items[0]["session"]["key"], "fw-history-048")
        self.assertEqual(items[0]["session"]["label"], "Tempo Build")
        self.assertIsNone(items[1]["session"]["label"])
        self.assertNotEqual(items[0]["session"]["key"], items[1]["session"]["key"])

    def test_terminal_key_value_sample_keeps_session_before_close_in_history(self) -> None:
        items = serial_bridge.parse_firmware_history(
            [
                "Device serial: PM-KV-END-002",
                "Session ID=fw-history-046; Session label=Cooldown",
                "Time=09:00:02.000; Power=188W; Cadence=82rpm; Crank revs=1700",
                "Time=09:00:03.000; Power=0W; Cadence=0rpm; Crank revs=1701; Session ID=fw-history-046; Session complete=true",
                "Time=09:00:04.000; Power=210W; Cadence=88rpm; Crank revs=1702",
            ],
            self.args,
            self.state,
        )

        self.assertEqual(len(items), 3)
        self.assertEqual(items[0]["session"]["key"], "fw-history-046")
        self.assertEqual(items[1]["session"]["key"], "fw-history-046")
        self.assertEqual(items[1]["session"]["label"], "Cooldown")
        self.assertIsNone(items[2]["session"]["label"])
        self.assertNotEqual(items[1]["session"]["key"], items[2]["session"]["key"])

    def test_terminal_key_value_live_sample_keeps_session_before_close(self) -> None:
        self.assertFalse(
            serial_bridge.parse_firmware_line(
                "Session ID=fw-live-046; Session label=Cooldown",
                self.args,
                self.state,
            )
        )

        payload = serial_bridge.parse_firmware_line(
            "Power=0W; Cadence=0rpm; Crank revs=1701; Session ID=fw-live-046; Session complete=true",
            self.args,
            self.state,
        )

        self.assertIsInstance(payload, dict)
        self.assertEqual(payload["session"]["key"], "fw-live-046")
        self.assertEqual(payload["session"]["label"], "Cooldown")
        self.assertIsNone(self.state.current_session_payload()["key"])

    def test_key_value_block_aliases_open_and_close_history_sessions(self) -> None:
        items = serial_bridge.parse_firmware_history(
            [
                "Device serial: PM-KV-BLOCK-001",
                "Block ID=2; Block label=Threshold Build",
                "Time=09:00:02.000; Power=302W; Cadence=94rpm; Crank revs=1700",
                "Block ID=2; Block complete=true",
                "Time=09:00:03.000; Power=240W; Cadence=80rpm; Crank revs=1701",
            ],
            self.args,
            self.state,
        )

        self.assertEqual(len(items), 2)
        self.assertEqual(items[0]["session"]["key"], "session-2")
        self.assertEqual(items[0]["session"]["label"], "Threshold Build")
        self.assertEqual(items[0]["session"]["source"], "firmware_marker")
        self.assertIsNone(items[1]["session"]["label"])
        self.assertNotEqual(items[0]["session"]["key"], items[1]["session"]["key"])

    def test_key_value_lap_aliases_apply_to_live_payload(self) -> None:
        self.assertFalse(
            serial_bridge.parse_firmware_line(
                "Lap ID=7; Lap label=Final Surge",
                self.args,
                self.state,
            )
        )

        payload = serial_bridge.parse_firmware_line(
            "Power=318W; Cadence=96rpm; Speed=34.2kph; Crank revs=1550; Signal quality=excellent",
            self.args,
            self.state,
        )

        self.assertIsInstance(payload, dict)
        self.assertEqual(payload["session"]["key"], "session-7")
        self.assertEqual(payload["session"]["label"], "Final Surge")
        self.assertEqual(payload["session"]["source"], "firmware_marker")

        self.assertFalse(
            serial_bridge.parse_firmware_line(
                "Lap ID=7; Lap complete=true",
                self.args,
                self.state,
            )
        )

        payload = serial_bridge.parse_firmware_line(
            "Power=244W; Cadence=82rpm; Speed=30.1kph; Crank revs=1551; Signal quality=good",
            self.args,
            self.state,
        )

        self.assertIsInstance(payload, dict)
        self.assertIsNone(payload["session"]["key"])
        self.assertIsNone(payload["session"]["label"])
        self.assertIsNone(payload["session"]["source"])

    def test_parse_firmware_history_accepts_prefixed_monitor_samples(self) -> None:
        items = serial_bridge.parse_firmware_history(
            [
                "Firmware: v3.2.0-commercial",
                "Device serial: PM-MONITOR-001",
                "[2026-03-26 09:00:01.100] INFO: 185N, 1.52m/s, 282W, -1/-16, 1249, 1/1",
                "[2026-03-26 09:00:01.300] INFO: 192N, 1.56m/s, 300W, -2/-15, 1250, 1/1",
            ],
            self.args,
            self.state,
        )

        self.assertEqual(len(items), 2)
        self.assertEqual(items[0]["timestamp_source"], "prefixed")
        self.assertEqual(items[0]["recorded_at"], "2026-03-26T09:00:01.100+08:00")
        self.assertEqual(items[0]["device"]["firmware"], "v3.2.0-commercial")
        self.assertEqual(items[0]["device"]["serial"], "PM-MONITOR-001")
        self.assertEqual(items[0]["ride"]["power_w"], 282.0)
        self.assertGreater(items[0]["ride"]["cadence_rpm"], 40.0)
        self.assertEqual(items[1]["recorded_at"], "2026-03-26T09:00:01.300+08:00")

    def test_repeated_explicit_session_metadata_does_not_reopen_same_history_session(self) -> None:
        items = serial_bridge.parse_firmware_history(
            [
                "Device serial: PM-KV-SESSION-001",
                "Session ID=fw-history-042; Session label=Threshold Build",
                "Revs=12, Rotation_ms=670, Power=310W, Cadence=92rpm, Force=196N",
                "Session ID=fw-history-042; Session label=Threshold Build",
                "Revs=13, Rotation_ms=640, Power=295W, Cadence=89rpm, Force=188N",
            ],
            self.args,
            self.state,
        )

        self.assertEqual(len(items), 2)
        self.assertEqual(items[0]["session"]["key"], "fw-history-042")
        self.assertEqual(items[1]["session"]["key"], "fw-history-042")
        self.assertEqual(items[0]["session"]["label"], "Threshold Build")
        self.assertEqual(items[1]["session"]["label"], "Threshold Build")

    def test_parse_firmware_history_splits_on_session_end_marker(self) -> None:
        items = serial_bridge.parse_firmware_history(
            [
                "Session start: Warmup",
                "12, 670, 310, 92, 196",
                "Session end: Warmup",
                "13, 640, 295, 89, 188",
            ],
            self.args,
            self.state,
        )

        self.assertEqual(len(items), 2)
        self.assertEqual(items[0]["session"]["label"], "Warmup")
        self.assertEqual(items[0]["session"]["source"], "firmware_marker")
        self.assertNotEqual(items[0]["session"]["key"], items[1]["session"]["key"])
        self.assertIsNone(items[1]["session"]["label"])
        self.assertEqual(items[1]["session"]["source"], "bridge_sequence")

    def test_session_end_marker_does_not_close_different_active_label(self) -> None:
        items = serial_bridge.parse_firmware_history(
            [
                "Session start: Warmup",
                "12, 670, 310, 92, 196",
                "Session end: Cooldown",
                "13, 640, 295, 89, 188",
            ],
            self.args,
            self.state,
        )

        self.assertEqual(len(items), 2)
        self.assertEqual(items[0]["session"]["key"], items[1]["session"]["key"])
        self.assertEqual(items[1]["session"]["label"], "Warmup")

    def test_parse_firmware_line_ignores_labeled_history_header(self) -> None:
        self.assertFalse(
            serial_bridge.parse_firmware_line(
                "revs,rotation_ms,power,cadence,force",
                self.args,
                self.state,
            )
        )

    def test_parse_history_start_rejects_invalid_value(self) -> None:
        with self.assertRaises(SystemExit):
            serial_bridge.parse_history_start("not-a-date")

    def test_handle_history_payload_writes_batch_metadata_for_stdin_imports(self) -> None:
        args = argparse.Namespace(
            **vars(self.args),
            target="history-file",
            url="http://127.0.0.1:8787/api/ingest/history",
            stdin=True,
            input_format="firmware-text",
            port=None,
        )
        items = [{"recorded_at": "2026-03-26T09:00:00.670+08:00"}]

        with (
            mock.patch.object(serial_bridge, "iso_now", return_value="2026-03-26T01:02:03.456+00:00"),
            mock.patch.object(serial_bridge, "write_json") as write_json,
        ):
            serial_bridge.handle_history_payload(items, args)

        write_json.assert_called_once()
        path, payload = write_json.call_args.args
        self.assertEqual(path, serial_bridge.DEFAULT_HISTORY_FILE)
        self.assertEqual(payload["items"], items)
        self.assertEqual(payload["batch_id"], "bridge-history-20260326T0102034560000")
        self.assertEqual(payload["captured_at"], "2026-03-26T01:02:03.456+00:00")
        self.assertEqual(payload["source"]["kind"], "firmware_bridge")
        self.assertEqual(payload["source"]["name"], "Serial bridge stdin")
        self.assertEqual(payload["source"]["file"], "stdin://firmware-text")

    def test_handle_history_payload_posts_batch_metadata_for_serial_port_imports(self) -> None:
        args = argparse.Namespace(
            **vars(self.args),
            target="history-http",
            url="http://127.0.0.1:8787/api/ingest/history",
            stdin=False,
            input_format="firmware-text",
            port="COM7",
        )
        items = [{"recorded_at": "2026-03-26T09:00:00.670+08:00"}]

        with (
            mock.patch.object(serial_bridge, "iso_now", return_value="2026-03-26T09:10:11.120+08:00"),
            mock.patch.object(serial_bridge, "post_json") as post_json,
        ):
            serial_bridge.handle_history_payload(items, args)

        post_json.assert_called_once()
        url, payload = post_json.call_args.args
        self.assertEqual(url, "http://127.0.0.1:8787/api/ingest/history")
        self.assertEqual(payload["items"], items)
        self.assertEqual(payload["batch_id"], "bridge-history-20260326T0910111200800")
        self.assertEqual(payload["captured_at"], "2026-03-26T09:10:11.120+08:00")
        self.assertEqual(payload["source"]["kind"], "firmware_bridge")
        self.assertEqual(payload["source"]["name"], "Serial bridge COM7")
        self.assertEqual(payload["source"]["file"], "serial://COM7")


if __name__ == "__main__":
    unittest.main()
