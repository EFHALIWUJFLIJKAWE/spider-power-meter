# API Schema

## `/api/app`

返回完整商业版前端数据：

```json
{
  "timestamp": "2026-03-24T16:45:00+08:00",
  "brand": {},
  "live": {},
  "alerts": [],
  "sessions": {},
  "devices": {},
  "service": {},
  "releases": {}
}
```

### `brand`

- `name`
- `edition`

### `live`

实时设备快照，结构与 `/api/live` 相同。

### `alerts`

数组，每项包含：

- `severity`
- `title`
- `detail`

### `sessions.summary`

- `today_rides`
- `today_distance_km`
- `best_20min_w`
- `weekly_tss`

### `sessions.items[]`

- `id`
- `title`
- `date`
- `duration_min`
- `distance_km`
- `avg_power_w`
- `np_w`
- `avg_cadence_rpm`
- `status`

### `devices.summary`

- `online`
- `total`
- `needs_service`
- `beta_firmware`

### `devices.items[]`

- `name`
- `owner`
- `firmware`
- `battery_pct`
- `signal_quality`
- `status`
- `last_seen`

### `service.diagnostics[]`

- `label`
- `value`
- `detail`

### `service.queue[]`

- `ticket`
- `device`
- `issue`
- `priority`

### `service.workflow`

- `warmup`
- `zero`
- `calibrate`
- `ride`
- `sync`

### `releases.current`

- `version`
- `channel`
- `rollout_pct`

### `releases.pipeline[]`

- `version`
- `channel`
- `status`
- `focus`

## `/api/live`

返回轻量实时快照：

```json
{
  "timestamp": "2026-03-24T16:45:00+08:00",
  "source": {},
  "device": {},
  "ride": {},
  "quality": {},
  "workflow": {},
  "events": []
}
```

## `/api/ingest/live`

`POST` 一个与 `/api/live` 相同结构的 JSON 对象即可。

同时也支持桥接脚本传入简化结构，例如：

```json
{
  "timestamp": "2026-03-24T17:10:00+08:00",
  "power": 252.4,
  "cadence": 88.7,
  "torque": 45.1,
  "speed": 32.0,
  "battery": 84.3,
  "temperature": 28.8,
  "zero_offset_counts": 11,
  "crank_revs": 1284,
  "signal_quality": "excellent",
  "serial": "PM-240324-001"
}
```

`serial_bridge.py` 会把这类简化输入自动归一化成标准 `live` 结构。

## `/api/ingest/app`

`POST` 一个完整 `/api/app` 结构的 JSON 对象即可，适合后续真正的设备云或本地聚合服务直接推送业务全量快照。
## Offline History File

When `serial_bridge.py` runs with `--target history-file`, it writes a batch payload to `runtime/history-import.json`.
`preview_server.py` auto-ingests that file before serving `/api/app`, `/api/live`, `/api/history/*`, `/api/export/diagnostics.json`, or `/api/health`.
