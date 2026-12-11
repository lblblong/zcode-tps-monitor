import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bridgeLastError, fetchBridgeSessions, pollBridge } from "./scripts/lib/bridge.mjs";

const numbers = new Intl.NumberFormat("en-US");
const compactRates = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 0 });
const rateValue = (value) => {
  const rounded = Math.round(value);
  return rounded < 1000 ? String(rounded) : compactRates.format(rounded).replace(/K$/, "k");
};
const countText = (value) => value == null ? "—" : numbers.format(value);

const chinese = {
  header: "会话统计",
  steps: (turns, steps) => `${countText(turns)} 轮 ${countText(steps)} 步`,
  model: "模型用时",
  tool: "工具调用用时",
  ttft: "首 token 平均（TTFT）",
  tps: "输出速度（TPS）",
  seconds: (ms) => `${(ms / 1000).toFixed(1)}秒`,
  minutes: (minutes, seconds) => seconds ? `${minutes}分${seconds}秒` : `${minutes}分`,
};

const english = {
  header: "Session stats",
  steps: (turns, steps) => `${countText(turns)} ${turns === 1 ? "turn" : "turns"} · ${countText(steps)} ${steps === 1 ? "step" : "steps"}`,
  model: "Model time",
  tool: "Tool time",
  ttft: "Avg TTFT",
  tps: "Output speed (TPS)",
  seconds: (ms) => `${(ms / 1000).toFixed(1)}s`,
  minutes: (minutes, seconds) => seconds ? `${minutes}m ${seconds}s` : `${minutes}m`,
};

const copyForLocale = (locale) => /^zh(?:[-_]|$)/i.test(locale) ? chinese : english;

// 桥接轮询:取到数据每秒一次;探不到服务(会话主机不是远端、钩子还没跑过)时 5 秒一次
const BRIDGE_INTERVAL_MS = 1000;
const BRIDGE_RETRY_MS = 5000;

// 扩展停用(重载/禁用/更新)时停掉桥接轮询:否则旧实例的定时器会一直对着已失效的上下文写底栏
let stopCurrent = null;
export function deactivate() {
  stopCurrent?.();
  stopCurrent = null;
}

function durationText(ms, copy) {
  if (ms == null || !Number.isFinite(ms)) return "—";
  if (ms < 60_000) return copy.seconds(ms);
  const totalSeconds = Math.round(ms / 1000);
  return copy.minutes(Math.floor(totalSeconds / 60), totalSeconds % 60);
}

// 纯文本 tooltip 没有表格能力:按 CJK 双宽估算列宽,用空格把数值推到右侧。
function displayWidth(text) {
  let width = 0;
  for (const char of text) {
    width += /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/u.test(char) ? 2 : 1;
  }
  return width;
}

function panelLine(label, value, width) {
  const gap = Math.max(1, width - displayWidth(label) - displayWidth(value));
  return label + " ".repeat(gap) + value;
}

function statsTooltip(summary, copy) {
  const { sessionTurns, turn } = summary ?? {};
  const dash = "—";
  const width = 28;
  const row = (label, value) => panelLine(label, value ?? dash, width);
  return [
    panelLine(copy.header, copy.steps(sessionTurns, turn?.requests), width),
    "─".repeat(24),
    row(copy.model, durationText(turn?.modelMs, copy)),
    row(copy.tool, durationText(turn?.toolMs, copy)),
    row(copy.ttft, durationText(turn?.ttftAvgMs, copy)),
    row(copy.tps, turn?.tokPerSec == null ? dash : `${rateValue(turn.tokPerSec)} tok/s`),
  ].join("\n");
}

function supportsDesktopVersion(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:\+[\w.-]+)?$/.exec(version);
  if (!match) return false;
  const [major, minor, patch] = match.slice(1).map(Number);
  return major > 3 || (major === 3 && (minor > 18 || (minor === 18 && patch >= 2)));
}

export async function activate(ctx) {
  let version;
  try {
    const manifest = join(process.resourcesPath, "app.asar", "package.json");
    ({ version } = JSON.parse(readFileSync(manifest, "utf8")));
  } catch {
    ctx.log.warn("Could not determine the ZCode Desktop version. TPS requires ZCode 3.18.2 or later.");
    return;
  }
  if (!supportsDesktopVersion(version)) {
    ctx.log.warn(`TPS requires ZCode 3.18.2 or later (installed: ${version}).`);
    return;
  }

  const directory = join(ctx.extension.dataPath, "rates");
  const completed = new Map();
  const estimates = new Map();
  const summaries = new Map();
  let copy = copyForLocale(Intl.DateTimeFormat().resolvedOptions().locale);
  const fileFor = (sessionId) => join(directory, `${encodeURIComponent(sessionId)}.json`);

  function show(sessionId) {
    const estimate = estimates.get(sessionId);
    const summary = summaries.get(sessionId);
    const average = summary?.turn?.tokPerSec ?? null;
    const rate = estimate?.rate ?? average ?? completed.get(sessionId);
    const text = rate == null ? "— tok/s" : `${rateValue(rate)} tok/s`;
    const tooltip = statsTooltip(summary, copy);
    ctx.slots.update("tps", { text, tooltip }, sessionId ? { sessionId } : "app");
  }

  async function refreshStats(sessionId) {
    try {
      const { queryTurn } = await import("./scripts/token-rate.mjs");
      summaries.set(sessionId, queryTurn(sessionId, { composer: true }));
      show(sessionId);
    } catch (error) {
      ctx.log.warn("Could not refresh TPS details", error);
    }
  }

  function restore(sessionId) {
    if (!completed.has(sessionId)) {
      let rate = null;
      try {
        const saved = JSON.parse(readFileSync(fileFor(sessionId), "utf8"));
        if (Number.isFinite(saved) && saved > 0) rate = saved;
      } catch (error) {
        if (error.code !== "ENOENT") ctx.log.warn("Could not read saved token rate", error);
      }
      completed.set(sessionId, rate);
    }
    show(sessionId);
    return refreshStats(sessionId);
  }

  function restoreVisible(sessions) {
    return Promise.all(sessions
      .filter(({ sessionId }) => !estimates.has(sessionId))
      .map(({ sessionId }) => restore(sessionId)));
  }

  const workbench = new Set();
  const trackWorkbench = (sessions) => {
    workbench.clear();
    for (const { sessionId } of sessions) workbench.add(sessionId);
    return sessions;
  };

  // 桥接:会话主机(如 WSL)上的数据服务拿不到这里的生成事件,改由扩展按秒轮询。
  // 工作台里登记的本地会话仍由生成事件驱动,桥接不覆盖它们。
  let bridgeLanes = [];
  const bridgeShown = new Map();
  let bridgeTimer;
  let stopped = false;
  stopCurrent = () => {
    stopped = true;
    if (bridgeTimer) clearTimeout(bridgeTimer);
  };

  function showBridge() {
    if (stopped) return;
    for (const lane of bridgeLanes) {
      if (workbench.has(lane.sessionId)) continue;
      const rate = lane.turn?.tokPerSec ?? lane.latest?.tokPerSec;
      const text = rate == null ? "— tok/s" : `${rateValue(rate)} tok/s`;
      const summary = { sessionTurns: lane.turns, turn: lane.turn ?? null };
      const tooltip = statsTooltip(summary, copy);
      const previous = bridgeShown.get(lane.sessionId);
      if (previous?.text === text && previous.tooltip === tooltip) continue;
      ctx.slots.update("tps", { text, tooltip }, { sessionId: lane.sessionId });
      bridgeShown.set(lane.sessionId, { text, tooltip });
    }
  }

  let lastBridgeError = null;
  async function pollBridgeTick() {
    if (stopped) return;
    const lanes = await fetchBridgeSessions();
    if (stopped) return;
    if (lanes) {
      bridgeLanes = lanes;
      showBridge();
      lastBridgeError = null;
    } else {
      // 同一个原因每 5 秒重试一次,只在原因变了的时候记一条,免得刷屏
      const message = String(bridgeLastError());
      if (message !== lastBridgeError) {
        lastBridgeError = message;
        ctx.log.warn(`Could not read the TPS bridge: ${message}`);
      }
    }
    if (stopped) return;
    bridgeTimer = setTimeout(pollBridgeTick, lanes ? BRIDGE_INTERVAL_MS : BRIDGE_RETRY_MS);
    bridgeTimer.unref?.();
  }

  show(null);
  ctx.env?.onDidChange?.(({ locale }) => {
    const next = copyForLocale(locale);
    if (next === copy) return;
    copy = next;
    show(null);
    for (const sessionId of new Set([...completed.keys(), ...estimates.keys(), ...summaries.keys()])) show(sessionId);
    showBridge();
  });

  // composer.status 必须绑定一个命令;点击状态位时刷新当前会话的悬停统计。
  ctx.commands.register("refresh", ({ scope }) => {
    const sessionId = scope.kind === "session" ? scope.sessionId : [...workbench][0];
    // 远端会话的数据在会话主机上,重读本地库没有意义:直接用桥接的最新一轮重画
    if (sessionId && bridgeLanes.some((lane) => lane.sessionId === sessionId)) return showBridge();
    return sessionId ? refreshStats(sessionId) : undefined;
  });
  ctx.workbench.onDidChange(({ sessions }) => restoreVisible(trackWorkbench(sessions)));
  ctx.models.onDidGenerate(({ sessionId, requestId, phase, outputTokensPerSecond: rate }) => {
    if (!Number.isFinite(rate) || rate <= 0) return;
    if (phase === "streaming") {
      estimates.set(sessionId, { requestId, rate });
      show(sessionId);
      return;
    }

    estimates.delete(sessionId);
    completed.set(sessionId, rate);
    show(sessionId);
    const destination = fileFor(sessionId);
    try {
      mkdirSync(directory, { recursive: true });
      writeFileSync(`${destination}.tmp`, JSON.stringify(rate), { mode: 0o600 });
      renameSync(`${destination}.tmp`, destination);
    } catch (error) {
      ctx.log.warn("Could not save completed token rate", error);
    }
    return refreshStats(sessionId);
  });
  await restoreVisible(trackWorkbench(await ctx.workbench.visibleSessions()));
  if (pollBridge()) {
    bridgeTimer = setTimeout(pollBridgeTick, 0);
    bridgeTimer.unref?.();
  }
}
