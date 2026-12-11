// 单元测试:node --test test/bridge.test.mjs
// 覆盖远程工作区桥接(scripts/lib/bridge.mjs、scripts/data-server.mjs 与 extension.mjs 的轮询):
//   ① 开关:WSL 里钩子默认拉起服务,其余环境保持原生;TPS_BRIDGE 显式开关优先;
//     桌面端默认轮询
//   ② 钩子拉起数据服务:不在才拉起、在则复用;/api/sessions 按泳道应答;服务退出时清掉 PID 文件
//   ③ 扩展:桥接泳道写进底栏与悬停卡片,内容没变不重复写;停用后不再轮询
// 夹具为临时 SQLite 库 + 本机临时端口上的 HTTP 服务,不依赖真机 ~/.zcode 数据。
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { activate, deactivate } from "../plugins/zcode-tps-monitor/extension.mjs";
import { bridgeRunning, ensureBridge, fetchBridgeSessions, pollBridge, serveBridge } from "../plugins/zcode-tps-monitor/scripts/lib/bridge.mjs";

process.removeAllListeners("warning");
process.on("warning", () => {});
const { DatabaseSync } = await import("node:sqlite");

// --- 夹具(被测模块都在调用时才读环境) ---
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tps-bridge-test-"));
process.env.ZCODE_USAGE_DB = path.join(tmp, "usage.sqlite");
process.env.TPS_MONITOR_STATE_FILE = path.join(tmp, "state.json");
process.env.TPS_DATA_SERVER_PID = path.join(tmp, "data-server.pid");
process.env.TOKEN_RATE_MIN_MS = "1";
process.on("exit", () => fs.rmSync(tmp, { recursive: true, force: true }));

const NOW = Date.now();

function buildDb(file) {
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE model_usage (
    session_id TEXT, status TEXT, query_source TEXT, model_id TEXT,
    output_tokens INTEGER, reasoning_tokens INTEGER, input_tokens INTEGER, cache_read_input_tokens INTEGER,
    first_token_at INTEGER, completed_at INTEGER, time_to_first_token_ms INTEGER, turn_id TEXT)`);
  return db;
}
{
  // 一条正常的对话请求:生成 1 秒、输出 100 token → 100 tok/s;首字 500 ms
  const db = buildDb(process.env.ZCODE_USAGE_DB);
  db.prepare(
    "INSERT INTO model_usage (session_id, status, query_source, model_id, output_tokens, reasoning_tokens," +
      " input_tokens, cache_read_input_tokens, first_token_at, completed_at, time_to_first_token_ms, turn_id)" +
      " VALUES ('sess-fixture', 'completed', 'main_turn', 'fixture', 100, 0, 1000, 0, ?, ?, 500, 'turn-1')"
  ).run(NOW - 10_000, NOW - 9_000);
  db.close();
}

async function waitFor(predicate, timeoutMs = 5000, message = "条件在限时内未满足") {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await predicate();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(message);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = http.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

test("开关:WSL 里钩子默认拉起服务,其余环境保持原生;TPS_BRIDGE 优先;桌面端默认轮询", (t) => {
  const originalRelease = os.release;
  t.after(() => {
    os.release = originalRelease;
    delete process.env.TPS_BRIDGE;
  });
  delete process.env.TPS_BRIDGE;
  os.release = () => "6.6.87.2-microsoft-standard-WSL2";
  assert.equal(serveBridge(), process.platform === "linux", "WSL 内核:仅 Linux 上默认开启");
  os.release = () => "23.0.0";
  assert.equal(serveBridge(), false, "非 WSL 内核默认不拉起");
  process.env.TPS_BRIDGE = "1";
  assert.equal(serveBridge(), true, "显式开启");
  process.env.TPS_BRIDGE = "off";
  assert.equal(serveBridge(), false, "显式关闭");
  assert.equal(pollBridge(), false, "桌面端随之停止轮询");
  delete process.env.TPS_BRIDGE;
  assert.equal(pollBridge(), true, "桌面端默认轮询:它无从得知会话主机在不在远端");
});

test("钩子拉起数据服务:不在才拉起、在则复用;/api/sessions 按泳道应答;退出时清掉 PID 文件", async (t) => {
  const port = await freePort();
  const pidFile = process.env.TPS_DATA_SERVER_PID;
  process.env.TPS_BRIDGE = "1";
  process.env.TPS_BRIDGE_PORT = String(port);
  process.env.TPS_BRIDGE_URL = `http://127.0.0.1:${port}`;
  let pid = 0;
  t.after(() => {
    try {
      if (pid) process.kill(pid);
    } catch {}
    delete process.env.TPS_BRIDGE;
    delete process.env.TPS_BRIDGE_PORT;
    delete process.env.TPS_BRIDGE_URL;
  });

  assert.equal(bridgeRunning(), false);
  assert.equal(ensureBridge(), false, "服务不在 → 拉起");
  pid = await waitFor(() => (bridgeRunning() ? Number(fs.readFileSync(pidFile, "utf8")) : 0));
  assert.equal(ensureBridge(), true, "服务已在 → 复用,不再拉起");
  assert.equal(Number(fs.readFileSync(pidFile, "utf8")), pid, "没有拉起第二个服务");

  const lanes = await waitFor(async () => {
    const value = await fetchBridgeSessions();
    return value?.length ? value : null;
  });
  const lane = lanes.find((entry) => entry.sessionId === "sess-fixture");
  assert.ok(lane, "夹具会话应出现在泳道里");
  assert.equal(lane.turn.tokPerSec, 100, "1 秒生成 100 token");
  assert.equal(lane.turn.modelMs, 1500, "生成 1000 ms + 首字 500 ms");
  assert.equal(lane.turn.toolMs, 0, "单段没有工具空档");
  assert.equal(lane.turn.ttftAvgMs, 500);

  process.kill(pid);
  pid = 0;
  await waitFor(async () => (await fetchBridgeSessions()) === null, 5000, "服务停掉后取数应失败");
  if (process.platform !== "win32") assert.equal(fs.existsSync(pidFile), false, "服务退出时清掉 PID 文件");
});

test("扩展:桥接泳道写进底栏与悬停卡片,内容没变不重复写;停用后不再轮询", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tps-bridge-ext-"));
  const app = path.join(root, "app.asar");
  fs.mkdirSync(app);
  fs.writeFileSync(path.join(app, "package.json"), JSON.stringify({ version: "3.18.2" }));
  Object.defineProperty(process, "resourcesPath", { value: root, configurable: true });

  const lane = {
    sessionId: "sess-remote", cwd: "/home/u/proj", label: "proj", model: "fixture", status: "active",
    lastAt: NOW, latest: null, turns: 4, history: [100], session: null,
    turn: {
      requests: 2, rated: 2, ttftMs: 900, ttftAvgMs: 900, modelMs: 12_000, toolMs: 3_000,
      firstAt: NOW - 30_000, lastAt: NOW - 10_000, genMs: 9_000, totalOutput: 900, totalReasoning: 0,
      tokPerSec: 100, peak: 120, current: true, totalMs: 30_000,
    },
  };
  let requests = 0;
  const server = http.createServer((req, res) => {
    requests += 1;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ sessions: [lane] }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  process.env.TPS_BRIDGE_URL = `http://127.0.0.1:${server.address().port}`;
  delete process.env.TPS_BRIDGE;

  const display = new Map();
  const tooltips = new Map();
  const updates = [];
  const ctx = {
    extension: { dataPath: path.join(root, "data") },
    log: { warn() {} },
    env: {
      // 宿主订阅后立即回调当前语言:测试进程的系统语言不一定是中文
      onDidChange(listener) {
        listener({ locale: "zh-CN" });
      },
    },
    commands: { register() {} },
    slots: {
      update(id, { text, tooltip }, scope) {
        const key = scope?.sessionId ?? scope;
        display.set(key, text);
        tooltips.set(key, tooltip);
        updates.push(key);
      },
    },
    workbench: { async visibleSessions() { return []; }, onDidChange() {} },
    models: { onDidGenerate() {} },
  };
  t.after(() => {
    deactivate();
    server.close();
    delete process.resourcesPath;
    delete process.env.TPS_BRIDGE_URL;
    fs.rmSync(root, { recursive: true, force: true });
  });

  await activate(ctx);
  await waitFor(() => display.get("sess-remote") === "100 tok/s");
  const tooltip = tooltips.get("sess-remote");
  assert.match(tooltip, /会话统计\s+4 轮 2 步/);
  assert.match(tooltip, /模型用时\s+12\.0秒/);
  assert.match(tooltip, /工具调用用时\s+3\.0秒/);
  assert.match(tooltip, /首 token 平均（TTFT）\s+0\.9秒/);
  assert.match(tooltip, /输出速度（TPS）\s+100 tok\/s/);
  assert.equal(display.get("app"), "— tok/s", "没有会话数据时底栏的占位");

  // 同一份数据再轮询一轮:不重复写
  const written = updates.filter((key) => key === "sess-remote").length;
  await new Promise((resolve) => setTimeout(resolve, 1500));
  assert.equal(updates.filter((key) => key === "sess-remote").length, written, "内容没变不重复写");

  // 停用后不再轮询服务
  deactivate();
  const seen = requests;
  await new Promise((resolve) => setTimeout(resolve, 1500));
  assert.equal(requests, seen, "停用后不再轮询服务");
  assert.equal(display.get("sess-remote"), "100 tok/s", "停用不清空已写入的底栏");
});
