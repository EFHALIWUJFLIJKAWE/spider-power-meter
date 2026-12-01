# Commercial Dashboard

这是完整商业版前端演示包的本地预览工程。

## 启动

在 PowerShell 里运行：

```powershell
py -3 preview_server.py
```

然后打开：

```text
http://127.0.0.1:8787
```

也可以直接运行：

```powershell
.\start-dashboard.ps1
```

或者一键启动整套：

```powershell
.\start-commercial-stack.ps1
```

## 数据接口

预览服务提供以下接口：

- `/api/app`
  返回完整商业版前端所需数据，包括实时数据、训练记录、设备列表、售后工单和固件发布信息。
- `/api/live`
  返回仅包含实时设备快照的轻量接口，方便桥接程序单独联调。
- `/api/ingest/app`
  允许桥接程序通过 `POST` 直接写入完整业务快照。
- `/api/ingest/live`
  允许桥接程序通过 `POST` 直接写入实时设备快照。
- `/api/ingest/history`
  允许桥接程序或离线导入脚本通过 `POST` 批量写入历史快照，支持 `{ "items": [...] }`、数组或单条样本。
- `/api/history/recent`
  返回最近实时快照历史。
- `/api/history/sessions`
  返回基于历史快照自动识别出的会话。
- `/api/export/snapshots.csv`
  导出历史快照 CSV。
- `/api/export/sessions.csv`
  导出自动识别会话 CSV。
- `/api/export/diagnostics.json`
  诊断导出现在额外包含按 `serial` 聚合的 `devices.summary/items`，可直接用于售后排障与历史设备识别。
  导出包含健康分、告警、服务诊断、自动会话摘要和当前实时设备状态的诊断包，便于售后排障与留档。
- `/api/health`
  返回服务健康状态与本地数据文件状态。

## 数据来源优先级

1. `runtime/app.json`
   优先作为完整业务数据源。
2. `runtime/live.json`
   实时区块优先使用这个文件覆盖 `app.json` 里的 `live`。
3. 内置 demo
   如果两个文件都没有，服务自动生成演示数据。

## 适合接入真实硬件的方式

- BLE 或串口桥接程序持续覆盖写入 `runtime/app.json`
- 桥接程序只负责实时流时，可先写 `runtime/live.json`
- 也可以直接通过 `/api/ingest/live` 或 `/api/ingest/app` 推送
- 固件导出的历史 CSV / JSON 行可先转换成包含 `recorded_at`、`serial`、`power_w`、`cadence_rpm` 等字段的样本，再批量 `POST` 到 `/api/ingest/history`
- 后续可把 `preview_server.py` 升级为 WebSocket 或正式 HTTP API 服务

## 串口桥接

如果本机还没有串口依赖，先执行：

```powershell
py -3 -m pip install pyserial
```

已经提供桥接脚手架：

```powershell
py -3 serial_bridge.py --port COM3 --target live-http --url http://127.0.0.1:8787/api/ingest/live
```

也可以直接写文件：

```powershell
py -3 serial_bridge.py --port COM3 --target live-file
```

如果设备当前只能通过日志或脚本输出 JSON 行，也可以先用标准输入联调：

```powershell
Get-Content sample-live-line.jsonl | py -3 serial_bridge.py --stdin --target live-http
```

当前桥接器也支持解析项目现有固件的监控文本输出，例如：

```powershell
Get-Content sample-firmware-monitor.log | py -3 serial_bridge.py --stdin --input-format firmware-text --target live-http
```

## 历史保留

服务会自动把实时快照写入本地 SQLite 历史库，并自动把历史保留在最近 `50000` 行以内，避免长时间运行把本地数据库无限撑大。

## 当前已经具备的商业版模块

- 实时控制台
- 训练记录
- 自动识别会话
- 设备管理
- 诊断售后
- 固件发布
- 历史导出
## Offline History Import

`serial_bridge.py --target history-file` writes a batch payload to `runtime/history-import.json`.
`preview_server.py` now auto-ingests that file before serving `/api/app`, `/api/live`, `/api/history/*`, `/api/export/diagnostics.json`, or `/api/health`.
When the firmware log lines already include timestamps such as `[2026-03-26 09:00:01.100]` or `[09:00:01.100]`,
the bridge now preserves those timestamps for imported history rows instead of flattening everything to rotation-based seconds.
If the firmware history output already includes `session key` / `session id` fields, the bridge preserves them so imported sessions stay traceable across history analytics, exports, and diagnostics.
History import diagnostics now also report how many rows used raw firmware timestamps, how many fell back to rotation-based timestamps, and how many prefixed timestamps had to be adjusted forward to keep the batch monotonic.
Rows that carry inline firmware timestamps such as `timestamp=2026-03-26T09:00:01.100+08:00` or `recorded_at=...` are now counted as raw timestamp evidence in diagnostics and session identity summaries, alongside bracket-prefixed timestamps.
Epoch-style inline timestamps such as `timestamp_ms=1774486801100` and `logged_at_s=1774486802.25` are also accepted and normalized into the import timezone before rows are persisted.
Elapsed-time aliases can also arrive as numeric seconds, such as `elapsed_s=2.5`, `duration_sec=3.1`, or `timer_seconds=4.25`.
History import payloads can also carry optional metadata such as `batch_id`, `captured_at`, and `source: { kind, name, file }`.
Those fields are preserved in `history-import-summary.json`, `/api/export/diagnostics.json`, and the service ingest diagnostics so support staff can trace which firmware export or API batch produced the latest archived rows.
