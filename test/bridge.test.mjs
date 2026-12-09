// 单元测试:node --test test/bridge.test.mjs
// 覆盖远程工作区桥接(scripts/lib/bridge.mjs 与 extension.mjs 里的轮询):
//   ① 开关:WSL 里钩子默认拉起服务,其余环境保持原生;TPS_BRIDGE 显式开关优先;
//     桌面端默认轮询
//   ② 钩子拉起大屏服务:服务不在才拉起、在则复用;服务退出时清掉 PID 文件
//   ③ 扩展:远端会话按会话写底栏,工作台里的会话不被覆盖,内容没变不重复写,
//     切换语言后重写;探不到服务时沿用上一轮数据;内置面板并入远端泳道;
//     排障日志默认不写,放上 bridge.debug 才写
// 夹具为临时 SQLite 库 + 本机临时端口上的 HTTP 服务,不依赖真机 ~/.zcode 数据。
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { activate, deactivate } from "../plugins/zcode-tps-monitor/extension.mjs";
import { bridgeRunning, ensureBridge, fetchBridgeSessions, pollBridge, serveBridge } from "../plugins/zcode-tps-monitor/scripts/lib/bridge.mjs";

process.removeAllListeners("warning");
process.on("warning", () => {});

const PLUGIN = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "plugins", "zcode-tps-monitor");

// --- 夹具(被测模块都在调用时才读环境) ---
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tps-bridge-test-"));
process.env.ZCODE_USAGE_DB = path.join(tmp, "usage.sqlite");
process.env.TPS_MONITOR_STATE_FILE = path.join(tmp, "state.json");
process.env.TPS_MONITOR_DASHBOARD_PID = path.join(tmp, "dashboard.pid");
process.env.TOKEN_RATE_MIN_MS = "1";
process.env.HOME = tmp; // 大屏服务与钩子按主目录找状态文件,隔离到夹具
process.on("exit", () => fs.rmSync(tmp, { recursive: true, force: true }));

function buildDb(file) {
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE model_usage (
    session_id TEXT, status TEXT, query_source TEXT, model_id TEXT,
    output_tokens INTEGER, reasoning_tokens INTEGER, input_tokens INTEGER, cache_read_input_tokens INTEGER,
    first_token_at INTEGER, completed_at INTEGER, time_to_first_token_ms INTEGER, turn_id TEXT);
    CREATE TABLE session (
    id TEXT PRIMARY KEY, directory TEXT NOT NULL, time_created INTEGER NOT NULL,
    time_updated INTEGER NOT NULL, time_deleted INTEGER)`);
  return db;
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

test("钩子拉起桥接服务:不在才拉起、在则复用,服务退出时清掉 PID 文件", async (t) => {
  const port = await freePort();
  process.env.TPS_BRIDGE = "1";
  process.env.TPS_BRIDGE_PORT = String(port);
  process.env.TPS_BRIDGE_URL = `http://127.0.0.1:${port}`;
  buildDb(process.env.ZCODE_USAGE_DB).close();
  const pidFile = process.env.TPS_MONITOR_DASHBOARD_PID;
  let pid = 0;
  t.after(() => {
    try {
      if (pid) process.kill(pid);
    } catch {}
    delete process.env.TPS_BRIDGE;
    delete process.env.TPS_BRIDGE_PORT;
  });
  assert.equal(bridgeRunning(), false);
  assert.equal(ensureBridge(), false, "服务不在 → 拉起");
  pid = await waitFor(() => (bridgeRunning() ? Number(fs.readFileSync(pidFile, "utf8")) : 0));
  assert.equal(ensureBridge(), true, "服务已在 → 复用,不再拉起");
  assert.equal(Number(fs.readFileSync(pidFile, "utf8")), pid, "没有拉起第二个服务");
  await waitFor(async () => (await fetch(`http://127.0.0.1:${port}/api/sessions`)).ok);
  assert.deepEqual(await fetchBridgeSessions(), [], "夹具库没有任何请求 → 空泳道");
  process.kill(pid);
  pid = 0;
  await waitFor(() => !fs.existsSync(pidFile), 5000, "服务退出后应清掉 PID 文件");
});

test("扩展桥接:远端会话按会话写底栏,工作台会话不被覆盖,内容没变不重复写", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tps-bridge-ext-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const app = path.join(root, "app.asar");
  const data = path.join(root, "data");
  fs.mkdirSync(app);
  fs.mkdirSync(data);
  fs.writeFileSync(path.join(app, "package.json"), JSON.stringify({ version: "3.18.2" }));
  Object.defineProperty(process, "resourcesPath", { value: root, configurable: true });

  // 本机库里只有工作台里那个本地会话
  const now = Date.now();
  process.env.ZCODE_USAGE_DB = path.join(root, "usage.sqlite");
  const db = buildDb(process.env.ZCODE_USAGE_DB);
  db.prepare("INSERT INTO session VALUES (?, ?, ?, ?, NULL)").run("sess-local", path.join(root, "proj"), now, now - 1000);
  db.prepare("INSERT INTO model_usage VALUES (?, 'completed', 'main_turn', 'fixture', 300, 0, 100, 0, ?, ?, 500, 'turn-1')")
    .run("sess-local", now - 61_000, now - 60_000);
  db.close();

  // 桥接服务的应答:一条远端会话,外加一条与工作台同 ID 的会话(后者必须被忽略)
  const remote = {
    sessionId: "sess-remote",
    cwd: "/home/u/proj",
    label: "proj",
    model: "fixture",
    status: "generating",
    lastAt: now,
    latest: { model: "fixture", outputTokens: 1200, reasoningTokens: 0, ttftMs: 2100, genMs: 15000, tokPerSec: 80, completedAt: now },
    turns: 7,
    turn: {
      requests: 3, rated: 3, ttftMs: 2100, ttftAvgMs: 2100, firstAt: now - 52_000, lastAt: now, genMs: 40000,
      modelMs: 42_100, toolMs: 9_900,
      totalOutput: 3600, totalReasoning: 0, tokPerSec: 90, peak: 120, current: true, totalMs: 52000,
    },
    history: [100, 110, 120],
    session: null,
  };
  const intruder = { ...remote, sessionId: "sess-local", latest: { ...remote.latest, tokPerSec: 999 } };
  let failing = false;
  let failedRequests = 0;
  const server = http.createServer((req, res) => {
    if (failing) {
      failedRequests += 1;
      res.writeHead(500);
      res.end();
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ sessions: [remote, intruder] }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  process.env.TPS_BRIDGE_URL = `http://127.0.0.1:${server.address().port}`;
  delete process.env.TPS_BRIDGE;

  const display = new Map();
  const tooltips = new Map();
  const updates = [];
  const views = new Map();
  let changeLocale;
  const ctx = {
    extension: { dataPath: data },
    log: { warn() {} },
    env: {
      onDidChange(listener) {
        changeLocale = listener;
        listener({ locale: "zh-CN" });
      },
    },
    commands: { register() {} },
    views: {
      register(id, view) { views.set(id, view); },
      async open() {},
    },
    slots: {
      update(id, { text, tooltip }, scope) {
        display.set(scope.sessionId ?? scope, text);
        tooltips.set(scope.sessionId ?? scope, tooltip);
        updates.push(scope.sessionId ?? scope);
      },
    },
    workbench: {
      async visibleSessions() { return [{ sessionId: "sess-local" }]; },
      onDidChange() {},
    },
    models: { onDidGenerate() {} },
  };
  const pushes = (id) => updates.filter((update) => update === id).length;
  t.after(() => {
    deactivate();
    server.close();
    delete process.resourcesPath;
    delete process.env.TPS_BRIDGE_URL;
  });

  await activate(ctx);
  await waitFor(() => display.get("sess-remote"));
  assert.equal(display.get("sess-remote"), "90 tok/s");
  const tooltip = tooltips.get("sess-remote");
  assert.match(tooltip, /会话统计\s+7 轮 3 步/);
  assert.match(tooltip, /模型用时\s+42\.1秒/);
  assert.match(tooltip, /工具调用用时\s+9\.9秒/);
  assert.match(tooltip, /首 token 平均（TTFT）\s+2\.1秒/);
  assert.match(tooltip, /输出速度（TPS）\s+90 tok\/s/);
  assert.equal(display.get("sess-local"), "300 tok/s", "工作台里的会话由本机均速驱动,桥接的 999 不覆盖");
  assert.equal(pushes("sess-remote"), 1);

  // 同一条数据轮询多少次都不重复写;速率变了才再写一次
  remote.latest = { ...remote.latest, tokPerSec: 90.5 };
  remote.turn = { ...remote.turn, tokPerSec: 90.5 };
  await waitFor(() => display.get("sess-remote") === "91 tok/s");
  assert.equal(pushes("sess-remote"), 2);

  // 切换语言:用新语言把桥接会话重写一遍
  changeLocale({ locale: "en-US" });
  await waitFor(() => /Session stats\s+7 turns · 3 steps/.test(tooltips.get("sess-remote")));
  assert.match(tooltips.get("sess-remote"), /Model time\s+42\.1s/);
  assert.match(tooltips.get("sess-remote"), /Tool time\s+9\.9s/);
  assert.match(tooltips.get("sess-remote"), /Avg TTFT\s+2\.1s/);
  assert.match(tooltips.get("sess-remote"), /Output speed \(TPS\)\s+91 tok\/s/);

  // 排障日志默认不写:连上、写入都没留下文件
  const logFile = path.join(data, "bridge.debug.log");
  assert.equal(fs.existsSync(logFile), false, "默认不写日志");

  // 探不到服务:沿用上一轮数据,不清空;打开排障开关后,断开连同失败原因记进日志
  fs.writeFileSync(path.join(data, "bridge.debug"), "");
  failing = true;
  await waitFor(() => failedRequests > 0);
  await waitFor(() => /"event":"down","sessions":0,"error":"HTTP 500"/.test(fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf8") : ""));
  assert.equal(display.get("sess-remote"), "91 tok/s");

  // 内置面板:远端泳道并入本机泳道,按最近活动排序,聚焦当前会话
  const panel = await views.get("dashboard").tools.sessions.run(undefined, { view: { sessionId: "sess-remote" } });
  assert.deepEqual(panel.sessions.map((session) => session.sessionId), ["sess-remote", "sess-local"]);
  assert.equal(panel.total, 2, "总数 = 本机总数 + 并入的远端泳道");
  assert.equal(panel.focusedSessionId, "sess-remote");

  // 服务恢复、速率变了:重新连上并再写一次
  remote.latest = { ...remote.latest, tokPerSec: 70 };
  remote.turn = { ...remote.turn, tokPerSec: 70 };
  failing = false;
  await waitFor(() => display.get("sess-remote") === "70 tok/s");
  assert.match(
    fs.readFileSync(logFile, "utf8"),
    /"event":"show","sessionId":"sess-remote","text":"70 tok\/s"\}\n\{"time":"[^"]+","event":"up","sessions":2\}/
  );
});

test("扩展停用:停掉桥接轮询,不再写已失效的上下文", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tps-bridge-stop-"));
  const app = path.join(root, "app.asar");
  fs.mkdirSync(app);
  fs.writeFileSync(path.join(app, "package.json"), JSON.stringify({ version: "3.18.2" }));
  Object.defineProperty(process, "resourcesPath", { value: root, configurable: true });

  const lane = {
    sessionId: "sess-live", cwd: "/home/u/proj", label: "proj", model: "fixture", status: "active", lastAt: Date.now(),
    latest: null, turns: 3,
    turn: {
      requests: 2, rated: 2, ttftMs: 900, ttftAvgMs: 900, modelMs: 12_000, toolMs: 3_000,
      firstAt: Date.now() - 30_000, lastAt: Date.now(), genMs: 9_000, totalOutput: 900, totalReasoning: 0,
      tokPerSec: 100, peak: 120, current: true, totalMs: 30_000,
    },
    history: [100],
    session: null,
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
  const ctx = {
    extension: { dataPath: path.join(root, "data") },
    log: { warn() {} },
    env: { onDidChange() {} },
    commands: { register() {} },
    views: { register() {}, async open() {} },
    slots: { update(id, { text }, scope) { display.set(scope?.sessionId ?? scope, text); } },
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
  await waitFor(() => display.get("sess-live") === "100 tok/s");
  deactivate();
  const seen = requests;
  await new Promise((resolve) => setTimeout(resolve, 1500));
  assert.equal(requests, seen, "停用后不再轮询服务");
  assert.equal(display.get("sess-live"), "100 tok/s", "停用不清空已写入的底栏");
});
