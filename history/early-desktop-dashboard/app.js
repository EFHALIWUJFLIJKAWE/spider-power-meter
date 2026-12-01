const POLL_INTERVAL_MS = 1200;

const viewTitles = {
  overview: "实时控制台",
  sessions: "训练记录",
  devices: "设备管理",
  service: "诊断售后",
  releases: "固件发布",
};

const workflowConfig = {
  warmup: {
    kicker: "精度优先",
    title: "预热稳定",
    description: "骑行前先让传感器和参考链路进入稳定区间，再执行归零。",
    items: [
      "观察温度和零点是否进入平稳区间。",
      "确认空载功率与踏频没有明显跳变。",
      "温差较大时，延长预热再执行归零。",
    ],
  },
  zero: {
    kicker: "零点关键",
    title: "零点归零",
    description: "停止踩踏后执行 tare，让当前 offset 与安装状态重新贴合。",
    items: [
      "保持曲柄无额外受力，避免踏板残余载荷。",
      "运输、重装或温差较大后优先做一次 zero offset。",
      "若零点持续漂移，优先排查机械预紧和温漂补偿。",
    ],
  },
  calibrate: {
    kicker: "标定确认",
    title: "标定确认",
    description: "确认倍率和已知载荷匹配，避免量程方向长期偏差。",
    items: [
      "用已知重量标定时，保持受力稳定。",
      "记录温度与偏移值，为后续温补建模留数据。",
      "长期偏高或偏低时，先看 multiplier，再看算法。",
    ],
  },
  ride: {
    kicker: "训练开始",
    title: "开始骑行",
    description: "起步后先观察 10 到 20 秒，确认 cadence 已锁定且功率没有异常尖峰。",
    items: [
      "关注功率和踏频节奏是否协调。",
      "爬坡时观察低踏频高负载下是否出现跳变。",
      "单边估算波动偏大时，下一步优先考虑整圈积分。",
    ],
  },
  sync: {
    kicker: "数据闭环",
    title: "收尾同步",
    description: "保存会话数据，回看零点、温度、踏频和功率波形，为下一轮优化留痕。",
    items: [
      "记录骑行前后温度和零点差值。",
      "保存会话数据，筛查尖峰和静止漂移。",
      "把异常样本单独标记，便于后续补偿建模。",
    ],
  },
};

const state = {
  activeView: "overview",
  selectedSerial: new URLSearchParams(window.location.search).get("serial") || null,
  selectedIdentity: new URLSearchParams(window.location.search).get("identity") || null,
  samples: [],
  sampleContextKey: null,
  history: { summary: {}, items: [] },
  historySessions: { summary: {}, items: [] },
  analytics: { summary: {}, highlights: [], attention: [], latest_session: null },
};

const ui = {
  brandName: document.getElementById("brand-name"),
  brandEdition: document.getElementById("brand-edition"),
  pageTitle: document.getElementById("page-title"),
  exportSnapshotsLink: document.getElementById("export-snapshots-link"),
  exportSessionsLink: document.getElementById("export-sessions-link"),
  exportDiagnosticsLink: document.getElementById("export-diagnostics-link"),
  sourceState: document.getElementById("source-state"),
  connectionState: document.getElementById("connection-state"),
  healthScore: document.getElementById("health-score"),
  lastUpdate: document.getElementById("last-update"),
  sidebarDevice: document.getElementById("sidebar-device"),
  sidebarFirmware: document.getElementById("sidebar-firmware"),
  sidebarLink: document.getElementById("sidebar-link"),
  sidebarSource: document.getElementById("sidebar-source"),
  sampleQuality: document.getElementById("sample-quality"),
  powerValue: document.getElementById("power-value"),
  cadenceValue: document.getElementById("cadence-value"),
  torqueValue: document.getElementById("torque-value"),
  speedValue: document.getElementById("speed-value"),
  balanceValue: document.getElementById("balance-value"),
  batteryValue: document.getElementById("battery-value"),
  avg10Value: document.getElementById("avg10-value"),
  avg60Value: document.getElementById("avg60-value"),
  runtimeValue: document.getElementById("runtime-value"),
  packetAgeValue: document.getElementById("packet-age-value"),
  batteryRing: document.getElementById("battery-ring"),
  trendChart: document.getElementById("trend-chart"),
  qualityList: document.getElementById("quality-list"),
  alertList: document.getElementById("alert-list"),
  eventList: document.getElementById("event-list"),
  todayRides: document.getElementById("today-rides"),
  todayDistance: document.getElementById("today-distance"),
  best20Power: document.getElementById("best20-power"),
  weeklyTss: document.getElementById("weekly-tss"),
  sessionList: document.getElementById("session-list"),
  detectedSessionSummary: document.getElementById("detected-session-summary"),
  detectedSessionList: document.getElementById("detected-session-list"),
  historySummary: document.getElementById("history-summary"),
  historyList: document.getElementById("history-list"),
  analyticsSummary: document.getElementById("analytics-summary"),
  analyticsSessionCount: document.getElementById("analytics-session-count"),
  analyticsDistance: document.getElementById("analytics-distance"),
  analyticsWork: document.getElementById("analytics-work"),
  analyticsHealth: document.getElementById("analytics-health"),
  analyticsHighlightList: document.getElementById("analytics-highlight-list"),
  analyticsAttentionList: document.getElementById("analytics-attention-list"),
  fleetOnline: document.getElementById("fleet-online"),
  fleetTotal: document.getElementById("fleet-total"),
  fleetService: document.getElementById("fleet-service"),
  fleetBeta: document.getElementById("fleet-beta"),
  deviceList: document.getElementById("device-list"),
  diagnosticList: document.getElementById("diagnostic-list"),
  serviceQueue: document.getElementById("service-queue"),
  ingestSummary: document.getElementById("ingest-summary"),
  ingestList: document.getElementById("ingest-list"),
  workflowState: document.getElementById("workflow-state"),
  workflowKicker: document.getElementById("workflow-kicker"),
  workflowTitle: document.getElementById("workflow-title"),
  workflowDescription: document.getElementById("workflow-description"),
  workflowChecklist: document.getElementById("workflow-checklist"),
  releaseCurrent: document.getElementById("release-current"),
  releaseChannel: document.getElementById("release-channel"),
  releaseRollout: document.getElementById("release-rollout"),
  releaseSerial: document.getElementById("release-serial"),
  releasePipeline: document.getElementById("release-pipeline"),
};

const htmlEscapeMap = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  "\"": "&quot;",
  "'": "&#39;",
};

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => htmlEscapeMap[char]);
}

function safeText(value, fallback = "-") {
  if (value == null || value === "") {
    return escapeHtml(fallback);
  }
  return escapeHtml(value);
}

function safeUrl(value) {
  if (!value) {
    return "#";
  }
  try {
    const url = new URL(String(value), window.location.origin);
    if (!["http:", "https:"].includes(url.protocol)) {
      return "#";
    }
    return escapeHtml(url.href);
  } catch {
    return "#";
  }
}

function emptyCard(title, detail = "等待数据写入后自动更新。") {
  return `
    <article class="stack-card tone-block-info empty-card">
      <strong>${escapeHtml(title)}</strong>
      <p>${escapeHtml(detail)}</p>
    </article>
  `;
}

function buildApiUrl(path, extraParams = {}) {
  const url = new URL(path, window.location.origin);
  if (state.selectedSerial) {
    url.searchParams.set("serial", state.selectedSerial);
  }
  if (!state.selectedSerial && state.selectedIdentity) {
    url.searchParams.set("identity", state.selectedIdentity);
  }
  Object.entries(extraParams).forEach(([key, value]) => {
    if (value == null || value === "") {
      return;
    }
    url.searchParams.set(key, String(value));
  });
  return `${url.pathname}${url.search}`;
}

function syncExportLinks() {
  ui.exportSnapshotsLink.href = buildApiUrl("/api/export/snapshots.csv");
  ui.exportSessionsLink.href = buildApiUrl("/api/export/sessions.csv");
  ui.exportDiagnosticsLink.href = buildApiUrl("/api/export/diagnostics.json");
}

function setSelectedFilter(serial, identity = null) {
  const normalizedSerial = String(serial || "").trim() || null;
  const normalizedIdentity = normalizedSerial ? null : String(identity || "").trim() || null;
  state.selectedSerial = normalizedSerial;
  state.selectedIdentity = normalizedIdentity;
  state.samples = [];
  state.sampleContextKey = null;
  const url = new URL(window.location.href);
  if (normalizedSerial) {
    url.searchParams.set("serial", normalizedSerial);
  } else {
    url.searchParams.delete("serial");
  }
  if (normalizedIdentity) {
    url.searchParams.set("identity", normalizedIdentity);
  } else {
    url.searchParams.delete("identity");
  }
  window.history.replaceState({}, "", `${url.pathname}${url.search}`);
  syncExportLinks();
  loadApp();
}

function fmtNumber(value, digits = 0) {
  if (value == null || Number.isNaN(Number(value))) {
    return "-";
  }
  return Number(value).toFixed(digits);
}

function fmtTime(value) {
  if (!value) {
    return "-";
  }
  return new Date(value).toLocaleString("zh-CN", { hour12: false });
}

function timestampAgeMs(value) {
  const time = value ? new Date(value).getTime() : NaN;
  if (!Number.isFinite(time)) {
    return null;
  }
  return Math.max(0, Date.now() - time);
}

function fmtAge(value) {
  if (value == null) {
    return "-";
  }
  if (value < 1000) {
    return "刚刚";
  }
  if (value < 60000) {
    return `${Math.round(value / 1000)} 秒前`;
  }
  if (value < 3600000) {
    return `${Math.round(value / 60000)} 分钟前`;
  }
  return `${Math.round(value / 3600000)} 小时前`;
}

function importSessionCount(summary) {
  if (!summary || typeof summary !== "object") {
    return 0;
  }
  return Math.max(Number(summary.explicit_session_count || 0), Number(summary.session_marker_count || 0));
}

function chipTone(value) {
  const normalized = String(value || "").toLowerCase();
  if (["connected", "online", "excellent", "locked", "synced", "good", "production"].includes(normalized)) {
    return "tone-ok";
  }
  if (["warn", "warning", "pending", "review", "beta", "fair", "queued", "testing", "service_due"].includes(normalized)) {
    return "tone-warn";
  }
  if (["offline", "bad", "weak", "planned", "error"].includes(normalized)) {
    return "tone-bad";
  }
  return "";
}

function blockTone(value) {
  const normalized = String(value || "").toLowerCase();
  if (["warn", "warning", "pending", "review", "fair", "service_due", "testing"].includes(normalized)) {
    return "tone-block-warn";
  }
  if (["bad", "offline", "weak", "planned", "error", "p1"].includes(normalized)) {
    return "tone-block-bad";
  }
  return "tone-block-info";
}

function renderExportLinks(urls) {
  const items = [];
  if (urls?.snapshots_csv) {
    items.push(`<a href="${safeUrl(urls.snapshots_csv)}" target="_blank" rel="noreferrer">Snapshots CSV</a>`);
  }
  if (urls?.sessions_csv) {
    items.push(`<a href="${safeUrl(urls.sessions_csv)}" target="_blank" rel="noreferrer">Sessions CSV</a>`);
  }
  if (urls?.diagnostics_json) {
    items.push(`<a href="${safeUrl(urls.diagnostics_json)}" target="_blank" rel="noreferrer">Diagnostics JSON</a>`);
  }
  return items.join(" / ");
}

function renderImportSource(summary) {
  if (!summary || typeof summary !== "object") {
    return "";
  }
  const parts = [];
  if (summary.source_name) {
    parts.push(summary.source_name);
  } else if (summary.source_kind === "history_file" && summary.source_file) {
    parts.push(String(summary.source_file).split(/[\\/]/).pop());
  } else if (summary.source_kind) {
    parts.push(summary.source_kind);
  }
  if (summary.source_file && !["history_file", "history_db_fallback"].includes(String(summary.source_kind || ""))) {
    parts.push(`file ${String(summary.source_file).split(/[\\/]/).pop()}`);
  }
  if (summary.batch_id) {
    parts.push(`batch ${summary.batch_id}`);
  }
  if (summary.captured_at) {
    parts.push(`captured ${fmtTime(summary.captured_at)}`);
  }
  if (summary.reconstructed) {
    parts.push("reconstructed");
  }
  return parts.join(" / ");
}

function renderDeviceImportSummary(device) {
  const parts = [];
  if (device.latest_import_source_name) {
    parts.push(device.latest_import_source_name);
  } else if (device.latest_import_source_kind) {
    parts.push(device.latest_import_source_kind);
  }
  if (device.latest_import_batch_id) {
    parts.push(`batch ${device.latest_import_batch_id}`);
  }
  if (device.latest_import_inserted != null) {
    parts.push(`rows ${fmtNumber(device.latest_import_inserted, 0)}`);
  }
  if (device.latest_import_session_count != null) {
    parts.push(`sessions ${fmtNumber(device.latest_import_session_count, 0)}`);
  }
  if (device.latest_import_missing_serial_rows != null && Number(device.latest_import_missing_serial_rows) > 0) {
    parts.push(`missing-serial ${fmtNumber(device.latest_import_missing_serial_rows, 0)}`);
  }
  const capturedAt = device.latest_import_captured_at || device.latest_import_stored_at;
  if (capturedAt) {
    parts.push(fmtTime(capturedAt));
  }
  if (device.latest_import_reconstructed) {
    parts.push("reconstructed");
  }
  return parts.join(" / ");
}

function healthTone(score) {
  if (score == null || Number.isNaN(Number(score))) {
    return "";
  }
  if (Number(score) >= 85) {
    return "tone-ok";
  }
  if (Number(score) >= 70) {
    return "tone-warn";
  }
  return "tone-bad";
}

function setActiveView(view) {
  state.activeView = view;
  ui.pageTitle.textContent = viewTitles[view] || "Power Meter Console";
  document.querySelectorAll(".nav-button").forEach((button) => {
    button.classList.toggle("is-active", button.dataset.view === view);
  });
  document.querySelectorAll(".view-panel").forEach((panel) => {
    panel.classList.toggle("is-active", panel.dataset.view === view);
  });
}

function renderWorkflow(step) {
  const key = workflowConfig[step] ? step : "warmup";
  const workflow = workflowConfig[key];
  ui.workflowState.textContent = workflow.title;
  ui.workflowKicker.textContent = workflow.kicker;
  ui.workflowTitle.textContent = workflow.title;
  ui.workflowDescription.textContent = workflow.description;
  ui.workflowChecklist.innerHTML = workflow.items.map((item) => `<li>${safeText(item)}</li>`).join("");
  document.querySelectorAll(".workflow-step").forEach((button) => {
    button.classList.toggle("is-active", button.dataset.step === key);
  });
}

function buildSampleContextKey(live) {
  const device = live?.device || {};
  const source = live?.source || {};
  const session = live?.session || {};
  return [
    state.selectedSerial || "",
    state.selectedIdentity || "",
    device.serial || "",
    device.name || "",
    device.firmware || "",
    session.key || "",
    source.mode || "",
  ].join("|");
}

function hasLiveSample(live) {
  if (!live || typeof live !== "object") {
    return false;
  }
  if (!live.timestamp) {
    return false;
  }
  const ride = live.ride || {};
  return [
    ride.power_w,
    ride.cadence_rpm,
    ride.torque_nm,
    ride.speed_kph,
    ride.crank_revs,
    ride.packet_age_ms,
  ].some((value) => value != null && value !== "");
}

function pushSample(live) {
  if (!hasLiveSample(live)) {
    return false;
  }
  const contextKey = buildSampleContextKey(live);
  if (state.sampleContextKey !== contextKey) {
    state.samples = [];
    state.sampleContextKey = contextKey;
  }
  const ride = live.ride || {};
  state.samples.push({
    power: Number(ride.power_w ?? 0),
    cadence: Number(ride.cadence_rpm ?? 0),
  });
  if (state.samples.length > 50) {
    state.samples.shift();
  }
  return true;
}

function buildLinePath(values, width, height, min, max) {
  const range = max - min || 1;
  return values
    .map((value, index) => {
      const x = values.length === 1 ? width : (index / (values.length - 1)) * width;
      const y = height - ((value - min) / range) * (height - 24) - 12;
      return `${index === 0 ? "M" : "L"} ${x.toFixed(2)} ${y.toFixed(2)}`;
    })
    .join(" ");
}

function buildAreaPath(values, width, height, min, max) {
  const line = buildLinePath(values, width, height, min, max);
  return `${line} L ${width} ${height} L 0 ${height} Z`;
}

function renderChart() {
  const width = 760;
  const height = 260;
  if (state.samples.length < 2) {
    ui.trendChart.innerHTML = `
      <text class="chart-empty-label" x="50%" y="50%" text-anchor="middle" dominant-baseline="middle">
        等待第二个实时样本生成趋势线
      </text>
    `;
    return;
  }

  const powerSeries = state.samples.map((sample) => sample.power);
  const cadenceSeries = state.samples.map((sample) => sample.cadence * 3.1);
  const min = Math.min(...powerSeries, ...cadenceSeries) * 0.88;
  const max = Math.max(...powerSeries, ...cadenceSeries) * 1.08;
  const range = max - min || 1;

  const grid = [0.2, 0.4, 0.6, 0.8]
    .map((ratio) => `<line class="chart-grid-line" x1="0" y1="${(height * ratio).toFixed(2)}" x2="${width}" y2="${(height * ratio).toFixed(2)}"></line>`)
    .join("");

  const powerArea = buildAreaPath(powerSeries, width, height, min, max);
  const cadencePath = buildLinePath(cadenceSeries, width, height, min, max);
  const powerLast = powerSeries[powerSeries.length - 1];
  const cadenceLast = cadenceSeries[cadenceSeries.length - 1];
  const powerY = height - ((powerLast - min) / range) * (height - 24) - 12;
  const cadenceY = height - ((cadenceLast - min) / range) * (height - 24) - 12;

  ui.trendChart.innerHTML = `
    ${grid}
    <path class="chart-path-power" d="${powerArea}"></path>
    <path class="chart-path-cadence" d="${cadencePath}"></path>
    <circle class="chart-marker power" cx="${width}" cy="${powerY}" r="7"></circle>
    <circle class="chart-marker cadence" cx="${width}" cy="${cadenceY}" r="6"></circle>
  `;
}

function renderOverview(data) {
  const live = data.live || {};
  const source = live.source || {};
  const device = live.device || {};
  const ride = live.ride || {};
  const quality = live.quality || {};
  const hasLive = hasLiveSample(live);

  if (!hasLive) {
    state.samples = [];
    state.sampleContextKey = null;
  } else {
    pushSample(live);
  }
  renderChart();

  const selectedDeviceLabel = state.selectedSerial || state.selectedIdentity;
  const serialSuffix = selectedDeviceLabel ? ` / device ${selectedDeviceLabel}` : "";
  const liveTimestamp = data.timestamp || live.timestamp;
  const liveAgeMs = timestampAgeMs(liveTimestamp);
  const stale = liveAgeMs != null && liveAgeMs > POLL_INTERVAL_MS * 3;
  const criticalStale = liveAgeMs != null && liveAgeMs > POLL_INTERVAL_MS * 10;

  ui.sourceState.textContent = hasLive
    ? `数据源 ${source.mode || "-"}${serialSuffix}`
    : `数据源 历史归档视图${serialSuffix}`;
  ui.connectionState.textContent = hasLive ? (source.status || "unknown") : "history-only";
  ui.connectionState.className = `status-pill ${hasLive ? (criticalStale ? "tone-bad" : stale ? "tone-warn" : chipTone(source.status)) : "tone-warn"}`.trim();
  ui.lastUpdate.textContent = hasLive
    ? `更新: ${fmtTime(liveTimestamp)} / ${fmtAge(liveAgeMs)}`
    : "更新: 当前筛选仅包含历史归档，没有在线实时流";
  ui.lastUpdate.className = `status-pill ${hasLive ? (criticalStale ? "tone-bad" : stale ? "tone-warn" : "tone-ok") : "tone-warn"}`.trim();
  ui.sidebarDevice.textContent = device.name || "Cycle Power Meter";
  ui.sidebarFirmware.textContent = device.firmware || "-";
  ui.sidebarLink.textContent = source.status || "-";
  ui.sidebarSource.textContent = source.mode || "-";
  ui.sampleQuality.textContent = ride.signal_quality || "-";
  ui.sampleQuality.className = `chip ${chipTone(ride.signal_quality)}`.trim();
  ui.powerValue.textContent = fmtNumber(ride.power_w, 0);
  ui.cadenceValue.textContent = fmtNumber(ride.cadence_rpm, 0);
  ui.torqueValue.textContent = fmtNumber(ride.torque_nm, 1);
  ui.speedValue.textContent = fmtNumber(ride.speed_kph, 1);
  ui.balanceValue.textContent = ride.balance_left_pct == null ? "-" : `${fmtNumber(ride.balance_left_pct, 1)} / ${fmtNumber(100 - ride.balance_left_pct, 1)}`;
  ui.batteryValue.textContent = fmtNumber(device.battery_pct, 0);
  ui.avg10Value.textContent = `${fmtNumber(ride.avg10_power_w, 0)} W`;
  ui.avg60Value.textContent = `${fmtNumber(ride.avg60_power_w, 0)} W`;
  ui.runtimeValue.textContent = `${fmtNumber(device.runtime_hours_est, 1)} h`;
  ui.packetAgeValue.textContent = `${fmtNumber(ride.packet_age_ms, 0)} ms`;
  ui.batteryRing.style.setProperty("--battery-progress", fmtNumber(device.battery_pct, 0));

  const qualityCards = [
    { title: "IMU Sync", value: quality.imu_sync, detail: "Checks whether posture, temperature and angular-rate samples stay aligned." },
    { title: "Temp Compensation", value: quality.temperature_compensation, detail: "Shows the current thermal compensation model state." },
    { title: "Cadence Reference", value: quality.cadence_reference, detail: "Indicates which cadence reference source is active." },
    { title: "Power Model", value: quality.power_model, detail: "Summarizes the current power estimation model." },
  ];

  ui.qualityList.innerHTML = qualityCards
    .map((card) => `
      <article class="stack-card ${blockTone(card.value)}">
        <strong>${safeText(card.title)}</strong>
        <p>${safeText(card.value)}</p>
        <p class="meta-small">${safeText(card.detail)}</p>
      </article>
    `)
    .join("");

  const alerts = Array.isArray(data.alerts) ? data.alerts : [];
  ui.alertList.innerHTML = alerts.length
    ? alerts
        .map((alert) => `
          <article class="event-card ${blockTone(alert.severity)}">
            <strong>${safeText(alert.title, "提醒")}</strong>
            <p>${safeText(alert.detail)}</p>
          </article>
        `)
        .join("")
    : emptyCard("暂无业务提醒", "链路、传感器和数据质量当前没有新增异常。");

  const events = Array.isArray(live.events) ? live.events : [];
  ui.eventList.innerHTML = events.length
    ? events
        .map((event) => `
          <article class="event-card">
            <strong>${safeText(event.title, "运行事件")}</strong>
            <p>${safeText(event.detail)}</p>
            <p class="meta-small">${safeText(fmtTime(event.time))}</p>
          </article>
        `)
        .join("")
    : emptyCard("暂无运行事件", "实时桥接器产生事件后会显示在这里。");
}

function renderAnalytics(analytics) {
  const summary = analytics.summary || {};
  const highlights = Array.isArray(analytics.highlights) ? analytics.highlights : [];
  const attention = Array.isArray(analytics.attention) ? analytics.attention : [];
  const healthScore = summary.health_score;

  ui.healthScore.textContent = healthScore == null ? "鍋ュ悍鍒?-" : `鍋ュ悍鍒?${fmtNumber(healthScore, 0)}`;
  ui.healthScore.className = `status-pill ${healthTone(healthScore)}`.trim();
  ui.analyticsSummary.textContent = `${summary.total_sessions ?? 0} sessions / ${summary.needs_attention ?? 0} attention`;
  ui.analyticsSessionCount.textContent = fmtNumber(summary.total_sessions, 0);
  ui.analyticsDistance.textContent = fmtNumber(summary.total_distance_km, 1);
  ui.analyticsWork.textContent = fmtNumber(summary.total_work_kj, 1);
  ui.analyticsHealth.textContent = fmtNumber(summary.health_score, 0);

  ui.analyticsHighlightList.innerHTML = highlights
    .map((item) => `
      <article class="stack-card ${blockTone(item.tone)}">
        <strong>${safeText(item.label)}</strong>
        <p>${safeText(item.value)}${item.unit ? ` ${safeText(item.unit)}` : ""}</p>
        <p class="meta-small">${safeText(item.detail)}</p>
      </article>
    `)
    .join("");

  ui.analyticsAttentionList.innerHTML = attention.length
    ? attention
        .map((item) => `
          <article class="stack-card ${blockTone(item.severity)}">
            <strong>${safeText(item.title, "风险提醒")}</strong>
            <p>${safeText(item.detail)}</p>
          </article>
        `)
        .join("")
    : `
      <article class="stack-card tone-block-info">
        <strong>当前没有新增风险</strong>
        <p>链路、续航和温度状态保持稳定，适合继续联调和试验验证。</p>
      </article>
    `;
}

function renderSessions(sessions) {
  const summary = sessions.summary || {};
  const items = Array.isArray(sessions.items) ? sessions.items : [];

  ui.todayRides.textContent = fmtNumber(summary.today_rides, 0);
  ui.todayDistance.textContent = fmtNumber(summary.today_distance_km, 1);
  ui.best20Power.textContent = fmtNumber(summary.best_20min_w, 0);
  ui.weeklyTss.textContent = fmtNumber(summary.weekly_tss, 0);

  ui.sessionList.innerHTML = items
    .map((item) => `
      <article class="stack-card ${blockTone(item.status)}">
        <strong>${safeText(item.title)}</strong>
        <p>${safeText(item.date)} / ${safeText(item.duration_min)} 分钟 / ${fmtNumber(item.distance_km, 1)} km</p>
        <p class="meta-small">均功率 ${fmtNumber(item.avg_power_w, 0)} W / NP ${fmtNumber(item.np_w, 0)} W / 踏频 ${fmtNumber(item.avg_cadence_rpm, 0)} rpm / 状态 ${safeText(item.status)}</p>
      </article>
    `)
    .join("");

  const detectedSummary = state.historySessions.summary || {};
  const detectedItems = Array.isArray(state.historySessions.items) ? state.historySessions.items : [];
  const detectedWork = detectedSummary.total_work_kj == null ? "-" : `${fmtNumber(detectedSummary.total_work_kj, 1)} kJ`;
  const inferredSessions = detectedSummary.inferred_sessions ?? 0;
  const markerSessions = detectedSummary.session_marker_sessions ?? 0;
  const derivedSessions = detectedSummary.derived_timestamp_sessions ?? 0;
  ui.detectedSessionSummary.textContent = `${detectedSummary.total_sessions ?? 0} sessions / ${detectedWork} / markers ${markerSessions} / inferred ${inferredSessions} / derived-ts ${derivedSessions}`;

  ui.detectedSessionList.innerHTML = detectedItems
    .map((item) => `
      <article class="stack-card ${blockTone(item.session_identity_confidence || item.status)}">
        <strong>${safeText(item.title)}</strong>
        <p>${safeText(fmtTime(item.start_at))} -> ${safeText(fmtTime(item.end_at))} / ${fmtNumber(item.duration_minutes, 1)} 分钟 / ${fmtNumber(item.distance_km, 1)} km</p>
        <p class="meta-small">均功率 ${fmtNumber(item.avg_power_w, 0)} W / NP ${fmtNumber(item.np_w, 0)} W / 做功 ${fmtNumber(item.work_kj, 1)} kJ / 状态 ${safeText(item.status)}</p>
        <p class="meta-small">会话识别 ${safeText(item.session_identity_confidence)} / ${safeText(item.session_identity_summary, "等待固件会话标记")} / 时间戳 ${safeText(item.timestamp_quality)}</p>
        <p class="meta-small">证据覆盖 marker ${fmtNumber(item.session_marker_ratio_pct, 0)}% / raw-ts ${fmtNumber(item.raw_timestamp_ratio_pct, 0)}% / import ${fmtNumber(item.imported_ratio_pct, 0)}% / live ${fmtNumber(item.realtime_ratio_pct, 0)}%</p>
        <p class="meta-small">${safeText(item.issues_text, "状态稳定")}</p>
      </article>
    `)
    .join("");

  const historySummary = state.history.summary || {};
  const historyItems = Array.isArray(state.history.items) ? state.history.items : [];
  const totalRows = historySummary.total_rows ?? 0;
  const peakPower = historySummary.peak_power_w == null ? "-" : `${fmtNumber(historySummary.peak_power_w, 0)} W peak`;
  const prefixedRows = historyItems.filter((item) => item.timestamp_source === "prefixed").length;
  const derivedRows = historyItems.filter((item) => ["rotation_ms", "derived", "fallback"].includes(String(item.timestamp_source || "").toLowerCase())).length;
  ui.historySummary.textContent = `${totalRows} rows / ${peakPower} / prefixed ${prefixedRows} / derived ${derivedRows}`;

  ui.historyList.innerHTML = historyItems
    .slice(0, 12)
    .map((item) => `
      <article class="stack-card ${blockTone(item.source_status)}">
        <strong>${safeText(fmtTime(item.recorded_at))}</strong>
        <p>功率 ${fmtNumber(item.power_w, 0)} W / 踏频 ${fmtNumber(item.cadence_rpm, 0)} rpm / 扭矩 ${fmtNumber(item.torque_nm, 1)} Nm</p>
        <p class="meta-small">电池 ${fmtNumber(item.battery_pct, 0)}% / 温度 ${fmtNumber(item.temperature_c, 1)} °C / 圈数 ${fmtNumber(item.crank_revs, 0)} / 来源 ${safeText(item.source_mode)}</p>
        <p class="meta-small">时间戳 ${safeText(item.timestamp_source)}${item.timestamp_adjusted ? " / adjusted" : ""} / 会话 ${safeText(item.session_label || item.session_key || "bridge-sequence")}</p>
      </article>
    `)
    .join("");
}

function renderDevices(devices) {
  const summary = devices.summary || {};
  const items = Array.isArray(devices.items) ? devices.items : [];
  ui.fleetOnline.textContent = fmtNumber(summary.online, 0);
  ui.fleetTotal.textContent = fmtNumber(summary.total, 0);
  ui.fleetService.textContent = fmtNumber(summary.needs_service, 0);
  ui.fleetBeta.textContent = fmtNumber(summary.beta_firmware, 0);

  ui.deviceList.innerHTML = items
    .map((device) => `
      <article class="stack-card ${blockTone(device.status || device.ingest_status)}">
        <strong>${safeText(device.name)}</strong>
        <p>${safeText(device.owner)} / 固件 ${safeText(device.firmware)}</p>
        <p class="meta-small">Rows ${fmtNumber(device.history_rows, 0)} / realtime ${fmtNumber(device.realtime_rows, 0)} / imported ${fmtNumber(device.imported_rows, 0)} / tagged ${fmtNumber(device.tagged_history_rows, 0)}</p>
        <p class="meta-small">Sessions ${fmtNumber(device.session_count, 0)} / markers ${fmtNumber(device.session_marker_session_count, 0)} / explicit ${fmtNumber(device.explicit_session_count, 0)} / ingest ${safeText(device.ingest_status)} / signal ${safeText(device.signal_quality)} / status ${safeText(device.status)}</p>
        <p class="meta-small">Identity ${safeText(device.identity_source)}${device.serial_missing ? " / serial missing" : ""} / latest source ${safeText(device.latest_source_mode)}</p>
        <p class="meta-small">Attention ${safeText(device.attention_summary, "stable")}</p>
        <p class="meta-small">Timestamps ${safeText(device.timestamp_quality)} / ${safeText(device.timestamp_quality_summary, "原始 0 / 推导 0 / 校正 0")}</p>
        <p class="meta-small">Battery ${fmtNumber(device.battery_pct, 0)}% / floor ${fmtNumber(device.battery_floor_pct, 0)}% / packet avg ${fmtNumber(device.packet_age_avg_ms, 0)} ms / last ${fmtTime(device.last_seen)}</p>
        <p class="meta-small">Latest import ${safeText(renderDeviceImportSummary(device))}</p>
        <p class="meta-small stack-links">${renderExportLinks(device.export_urls) || "No device export links"}</p>
        ${
          (device.serial || device.identity_key)
            ? `<p class="meta-small stack-links"><button class="action-link action-link-button" type="button" data-device-serial="${safeText(device.serial || "")}" data-device-identity="${safeText(device.identity_key || "")}">${
                (device.serial && state.selectedSerial === device.serial)
                || (!device.serial && device.identity_key && state.selectedIdentity === device.identity_key)
                  ? "查看全局视图"
                  : "查看该设备"
              }</button></p>`
            : ""
        }
      </article>
    `)
    .join("");
}

function renderService(service, live) {
  const diagnostics = Array.isArray(service.diagnostics) ? service.diagnostics : [];
  const queue = Array.isArray(service.queue) ? service.queue : [];
  const ingest = service.ingest || {};
  const importSummary = ingest.import_summary || {};
  const sourceModes = Array.isArray(ingest.source_modes) ? ingest.source_modes : [];
  const sourceStatuses = Array.isArray(ingest.source_statuses) ? ingest.source_statuses : [];
  const recentEvents = Array.isArray(ingest.recent_events) ? ingest.recent_events : [];
  const taggedSessions = importSessionCount(importSummary);

  ui.diagnosticList.innerHTML = diagnostics
    .map((item) => `
      <article class="stack-card ${blockTone(item.value)}">
        <strong>${safeText(item.label)}</strong>
        <p>${safeText(item.value)}</p>
        <p class="meta-small">${safeText(item.detail)}</p>
      </article>
    `)
    .join("");

  ui.serviceQueue.innerHTML = queue
    .map((ticket) => `
      <article class="stack-card ${blockTone(ticket.priority)}">
        <strong>${safeText(ticket.ticket)}</strong>
        <p>${safeText(ticket.device)} / ${safeText(ticket.issue)}</p>
        <p class="meta-small">优先级 ${safeText(ticket.priority)}</p>
      </article>
    `)
    .join("");

  ui.ingestSummary.textContent = `${fmtNumber(ingest.total_rows, 0)} rows / ${fmtNumber(ingest.unique_devices, 0)} devices / ${fmtNumber(taggedSessions, 0)} tagged sessions`;
  ui.ingestList.innerHTML = [
    {
      title: "Latest Archive",
      value: `${fmtTime(ingest.latest_recorded_at)} / ${ingest.latest_source_mode || "-"} / ${ingest.latest_source_status || "-"}`,
      tone: "good",
      detail: "Latest persisted history snapshot",
    },
    {
      title: "Live Freshness",
      value: `${ingest.live_freshness || "pending"} / age ${ingest.live_age_seconds == null ? "-" : `${fmtNumber(ingest.live_age_seconds, 0)} s`} / packet ${fmtNumber(live?.ride?.packet_age_ms, 0)} ms`,
      tone: ingest.live_freshness || "pending",
      detail: recentEvents[0]?.detail || "Waiting for bridge telemetry",
    },
    {
      title: "Mode Coverage",
      value: sourceModes.length ? sourceModes.map((item) => `${item.mode} ${item.count}`).join(" / ") : "No archived sources yet",
      tone: sourceModes.length ? "good" : "pending",
      detail: recentEvents[1]?.detail || "Source coverage from persisted history",
    },
    {
      title: "Status Coverage",
      value: sourceStatuses.length ? sourceStatuses.map((item) => `${item.status} ${item.count}`).join(" / ") : "No archived status samples",
      tone: sourceStatuses.some((item) => ["error", "offline"].includes(String(item.status).toLowerCase())) ? "bad" : "good",
      detail: recentEvents.slice(2, 4).map((item) => `${fmtTime(item.time)} ${item.title}`).join(" / ") || "No recent bridge events",
    },
    {
      title: "Last Import",
      value: importSummary.normalized
        ? `${fmtTime(importSummary.stored_at)} / inserted ${fmtNumber(importSummary.inserted, 0)} / received ${fmtNumber(importSummary.normalized, 0)} / skipped ${fmtNumber((importSummary.missing_timestamp || 0) + (importSummary.invalid_items || 0), 0)} / deduped ${fmtNumber(importSummary.duplicates_ignored, 0)}${renderImportSource(importSummary) ? ` / ${renderImportSource(importSummary)}` : ""}`
        : "No history import summary",
      tone: importSummary.normalized
        ? ((importSummary.missing_timestamp || 0) + (importSummary.invalid_items || 0) > 0 ? "warn" : "good")
        : "pending",
      detail: recentEvents.find((item) => item.title === "最近历史导入")?.detail || "Latest firmware/history import batch",
    },
    {
      title: "Timestamp Provenance",
      value: importSummary.normalized
        ? `prefixed ${fmtNumber(importSummary.prefixed_timestamp_rows, 0)} / derived ${fmtNumber(importSummary.derived_timestamp_rows, 0)} / adjusted ${fmtNumber(importSummary.timestamp_adjustment_rows, 0)}`
        : "No timestamp provenance yet",
      tone: importSummary.normalized
        ? ((importSummary.derived_timestamp_rows || 0) > 0 || (importSummary.timestamp_adjustment_rows || 0) > 0 ? "warn" : "good")
        : "pending",
      detail: importSummary.normalized
        ? "Firmware timestamps kept when present; derived rows fell back to rotation timing."
        : "Shown after the first firmware/history batch is ingested.",
    },
    {
      title: "Session Identity",
      value: importSummary.normalized
        ? `explicit ${fmtNumber(importSummary.explicit_session_count, 0)} / marker ${fmtNumber(importSummary.session_marker_count, 0)} / rows ${fmtNumber(importSummary.imported_session_rows, 0)}`
        : "No imported session markers",
      tone: importSummary.normalized
        ? (taggedSessions > 0 ? "good" : "warn")
        : "pending",
      detail: importSummary.normalized
        ? [
            ...(Array.isArray(importSummary.explicit_session_labels) ? importSummary.explicit_session_labels : []),
            ...(Array.isArray(importSummary.session_marker_labels) ? importSummary.session_marker_labels : []),
          ].slice(0, 3).join(" / ") || "Imported rows were archived without reusable session markers."
        : "Shown after the first firmware/history batch is ingested.",
    },
    {
      title: "Exports",
      value: "Snapshots / Sessions / Diagnostics",
      tone: "good",
      detail: renderExportLinks({
        snapshots_csv: buildApiUrl("/api/export/snapshots.csv"),
        sessions_csv: buildApiUrl("/api/export/sessions.csv"),
        diagnostics_json: buildApiUrl("/api/export/diagnostics.json"),
      }),
    },
  ]
    .map((item) => `
      <article class="stack-card ${blockTone(item.tone)}">
        <strong>${safeText(item.title)}</strong>
        <p>${safeText(item.value)}</p>
        <p class="meta-small">${item.title === "Exports" ? item.detail : safeText(item.detail)}</p>
      </article>
    `)
    .join("");

  renderWorkflow(service.workflow || live.workflow?.recommended_step);
}

function renderReleases(releases, live) {
  const current = releases.current || {};
  const pipeline = Array.isArray(releases.pipeline) ? releases.pipeline : [];
  const device = live.device || {};

  ui.releaseCurrent.textContent = current.version || "-";
  ui.releaseChannel.textContent = current.channel || "-";
  ui.releaseRollout.textContent = current.rollout_pct == null ? "-" : `${fmtNumber(current.rollout_pct, 0)}%`;
  ui.releaseSerial.textContent = device.serial || "-";

  ui.releasePipeline.innerHTML = pipeline
    .map((release) => `
      <article class="stack-card ${blockTone(release.status)}">
        <strong>${safeText(release.version)}</strong>
        <p>${safeText(release.channel)} / ${safeText(release.status)}</p>
        <p class="meta-small">焦点项 ${safeText(release.focus)}</p>
      </article>
    `)
    .join("");
}

function renderApp(data) {
  const brand = data.brand || {};
  ui.brandName.textContent = brand.name || "Power Meter Console";
  ui.brandEdition.textContent = brand.edition || "Commercial Preview";
  renderOverview(data);
  renderAnalytics(state.analytics);
  renderSessions(data.sessions || {});
  renderDevices(data.devices || {});
  renderService(data.service || {}, data.live || {});
  renderReleases(data.releases || {}, data.live || {});
}

async function loadApp() {
  try {
    const [appResponse, historyResponse, historySessionsResponse, analyticsResponse] = await Promise.all([
      fetch(buildApiUrl("/api/app"), { cache: "no-store" }),
      fetch(buildApiUrl("/api/history/recent", { limit: 80 }), { cache: "no-store" }),
      fetch(buildApiUrl("/api/history/sessions", { limit: 5000 }), { cache: "no-store" }),
      fetch(buildApiUrl("/api/history/analytics", { limit: 5000 }), { cache: "no-store" }),
    ]);

    if (!appResponse.ok || !historyResponse.ok || !historySessionsResponse.ok || !analyticsResponse.ok) {
      throw new Error(`HTTP ${[appResponse, historyResponse, historySessionsResponse, analyticsResponse].map((response) => response.status).join("/")}`);
    }

    const [data, history, historySessions, analytics] = await Promise.all([
      appResponse.json(),
      historyResponse.json(),
      historySessionsResponse.json(),
      analyticsResponse.json(),
    ]);

    state.history = history;
    state.historySessions = historySessions;
    state.analytics = analytics;
    syncExportLinks();
    renderApp(data);
  } catch (error) {
    ui.sourceState.textContent = "数据源未连接";
    ui.connectionState.textContent = `获取失败: ${error.message}`;
    ui.connectionState.className = "status-pill tone-bad";
    ui.healthScore.textContent = "健康度 -";
    ui.healthScore.className = "status-pill";
  }
}

document.querySelectorAll(".nav-button").forEach((button) => {
  button.addEventListener("click", () => setActiveView(button.dataset.view));
});

document.querySelectorAll(".workflow-step").forEach((button) => {
  button.addEventListener("click", () => renderWorkflow(button.dataset.step));
});

ui.deviceList.addEventListener("click", (event) => {
  const trigger = event.target.closest("[data-device-serial], [data-device-identity]");
  if (!trigger) {
    return;
  }
  const serial = trigger.getAttribute("data-device-serial");
  const identity = trigger.getAttribute("data-device-identity");
  const isSelected =
    (serial && state.selectedSerial === serial)
    || (!serial && identity && state.selectedIdentity === identity);
  setSelectedFilter(isSelected ? null : serial, isSelected ? null : identity);
});

setActiveView("overview");
renderWorkflow("warmup");
syncExportLinks();
loadApp();
window.setInterval(loadApp, POLL_INTERVAL_MS);
