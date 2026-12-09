import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { activate } from "../plugins/zcode-tps-monitor/extension.mjs";

test("composer shows and restores per-session TPS on ZCode 3.18.2 and later", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "tps-composer-test-"));
  const app = join(root, "app.asar");
  mkdirSync(app);
  process.env.ZCODE_USAGE_DB = join(root, "usage.sqlite");
  process.env.TPS_MONITOR_STATE_FILE = join(root, "state.json");
  process.env.TPS_MONITOR_SESSIONS_DIR = join(root, "sessions");
  process.env.TPS_BRIDGE = "0"; // 关掉远程桥接轮询:测试不碰真机上可能在跑的桥接服务(见 test/bridge.test.mjs)
  process.env.TOKEN_RATE_MIN_MS = "1";
  mkdirSync(process.env.TPS_MONITOR_SESSIONS_DIR);
  const db = new DatabaseSync(process.env.ZCODE_USAGE_DB);
  db.exec(`CREATE TABLE message (session_id TEXT, data TEXT);
           CREATE TABLE model_usage (
             session_id TEXT, status TEXT, query_source TEXT, model_id TEXT,
             output_tokens INTEGER, reasoning_tokens INTEGER, input_tokens INTEGER,
             cache_read_input_tokens INTEGER, first_token_at INTEGER, completed_at INTEGER,
             time_to_first_token_ms INTEGER, turn_id TEXT
           );`);
  const addMessage = db.prepare("INSERT INTO message VALUES (?, ?)");
  for (const data of [{ role: "user" }, { role: "user", synthetic: true }, { role: "assistant" }]) {
    addMessage.run("sess-a", JSON.stringify(data));
  }
  const addRequest = db.prepare(
    "INSERT INTO model_usage VALUES (?, 'completed', 'main_turn', 'fixture', ?, 0, 100, 0, ?, ?, ?, ?)"
  );
  const now = Date.now();
  addRequest.run("sess-a", 83, now - 6000, now - 5968, 750, "turn-1");
  addRequest.run("sess-a", 15, now - 5000, now - 4974, 350, "turn-1");

  Object.defineProperty(process, "resourcesPath", { value: root, configurable: true });
  t.after(() => {
    db.close();
    delete process.resourcesPath;
    rmSync(root, { recursive: true, force: true });
  });

  async function load(version, sessionId, locale = "zh-CN") {
    writeFileSync(join(app, "package.json"), JSON.stringify({ version }));
    const display = new Map();
    const tooltips = new Map();
    const commands = new Map();
    const views = new Map();
    const opened = [];
    let select, receive, changeLocale;
    await activate({
      extension: { dataPath: join(root, "data") },
      log: { warn() {} },
      env: locale == null ? undefined : {
        onDidChange(listener) {
          changeLocale = listener;
          listener({ locale });
        },
      },
      commands: { register(id, run) { commands.set(id, run); } },
      views: {
        register(id, view) { views.set(id, view); },
        async open(id, scope) { opened.push({ id, scope }); },
      },
      slots: {
        update(id, { text, tooltip }, scope) {
          display.set(scope.sessionId ?? scope, text);
          tooltips.set(scope.sessionId ?? scope, tooltip);
        },
      },
      workbench: {
        async visibleSessions() { return [{ sessionId }]; },
        onDidChange(listener) { select = listener; },
      },
      models: { onDidGenerate(listener) { receive = listener; } },
    });
    return {
      display,
      tooltips,
      commands,
      views,
      opened,
      setLocale: (locale) => changeLocale({ locale }),
      switchTo: (id) => select({ sessions: [{ sessionId: id }] }),
      generate: (id, phase, rate) => receive({ sessionId: id, requestId: "request-1", phase, outputTokensPerSecond: rate }),
    };
  }

  for (const version of ["3.17.2", "3.18.0", "3.18.1"]) {
    assert.equal((await load(version, "sess-a")).display.size, 0, version);
  }

  const current = await load("3.18.2", "sess-a");
  assert.equal(current.display.get("app"), "— tok/s");
  assert.equal(current.display.get("sess-a"), "— tok/s");
  assert.match(current.tooltips.get("sess-a"), /会话统计\s+1 轮 2 步/);
  assert.match(current.tooltips.get("sess-a"), /模型用时\s+1\.2秒/);
  assert.match(current.tooltips.get("sess-a"), /工具调用用时\s+0\.6秒/);
  assert.match(current.tooltips.get("sess-a"), /首 token 平均（TTFT）\s+0\.6秒/);
  assert.match(current.tooltips.get("sess-a"), /输出速度（TPS）\s+—/);
  current.setLocale("en-US");
  assert.match(current.tooltips.get("sess-a"), /Session stats\s+1 turn · 2 steps/);
  assert.match(current.tooltips.get("sess-a"), /Model time\s+1\.2s/);
  assert.match(current.tooltips.get("sess-a"), /Tool time\s+0\.6s/);
  assert.match(current.tooltips.get("sess-a"), /Avg TTFT\s+0\.6s/);
  assert.match(current.tooltips.get("sess-a"), /Output speed \(TPS\)\s+—/);
  assert.match(current.tooltips.get("app"), /Open TPS monitor →$/);
  current.setLocale("zh-TW");
  assert.match(current.tooltips.get("sess-a"), /模型用时\s+1\.2秒/);
  assert.equal(current.views.get("dashboard").entry, "./dashboard/index.html");
  await current.commands.get("open-dashboard")({ scope: { kind: "session", sessionId: "sess-a" } });
  assert.deepEqual(current.opened, [{ id: "dashboard", scope: { sessionId: "sess-a" } }]);
  writeFileSync(join(root, "sessions", "sess-a.json"), JSON.stringify({ ts: now, promptTs: now - 1800 }));
  addMessage.run("sess-a", JSON.stringify({ role: "user" }));
  await current.generate("sess-a", "streaming", 42.1);
  assert.equal(current.display.get("sess-a"), "42 tok/s");
  const waiting = current.tooltips.get("sess-a");
  assert.match(waiting, /会话统计\s+2 轮 — 步/);
  assert.match(waiting, /模型用时\s+—/);
  assert.match(waiting, /工具调用用时\s+—/);
  assert.match(waiting, /首 token 平均（TTFT）\s+—/);
  assert.match(waiting, /输出速度（TPS）\s+—/);
  addRequest.run("sess-a", 1500, now - 1600, now - 1401, 200, "turn-2"); // 199 ms：仅计总量和耗时
  addRequest.run("sess-a", 80, now - 1300, now - 1100, 60, "turn-2"); // 200 ms：有效，400 tok/s
  addRequest.run("sess-a", 120, now - 1000, now - 600, 100, "turn-2"); // 400 ms：有效，300 tok/s
  await current.generate("sess-a", "final", 39.8);
  // 空闲默认显示本轮均速（80+120 tok / 600 ms），而不是最后一段的 39.8。
  assert.equal(current.display.get("sess-a"), "333 tok/s");
  assert.match(current.tooltips.get("sess-a"), /会话统计\s+2 轮 3 步/);
  assert.match(current.tooltips.get("sess-a"), /模型用时\s+1\.2秒/);
  assert.match(current.tooltips.get("sess-a"), /工具调用用时\s+0\.0秒/);
  assert.match(current.tooltips.get("sess-a"), /首 token 平均（TTFT）\s+0\.1秒/);
  assert.match(current.tooltips.get("sess-a"), /输出速度（TPS）\s+333 tok\/s/);
  // 卡片行数固定：等待时和统计出来后一样多，悬停期间不会长高。
  assert.equal(current.tooltips.get("sess-a").split("\n").length, waiting.split("\n").length);
  addRequest.run("sess-a", 20, now - 550, now - 349, 100, "turn-2");
  await current.generate("sess-a", "final", 39.8);
  // 新增一段后均速随有效样本重算：(80+120+20) tok / 801 ms。
  assert.equal(current.display.get("sess-a"), "275 tok/s");
  assert.match(current.tooltips.get("sess-a"), /会话统计\s+2 轮 4 步/);
  assert.match(current.tooltips.get("sess-a"), /模型用时\s+1\.5秒/);
  assert.match(current.tooltips.get("sess-a"), /工具调用用时\s+0\.0秒/);
  assert.match(current.tooltips.get("sess-a"), /输出速度（TPS）\s+275 tok\/s/);
  await current.switchTo("sess-b");
  assert.equal(current.display.get("sess-b"), "— tok/s");
  await current.generate("sess-b", "final", 112.6);
  assert.equal(current.display.get("sess-a"), "275 tok/s");

  const restarted = await load("3.19.0", "sess-b");
  assert.equal(restarted.display.get("sess-b"), "113 tok/s");
  await restarted.switchTo("sess-a");
  assert.equal(restarted.display.get("sess-a"), "275 tok/s");

  for (const [rate, text] of [[154.3, "154"], [999.4, "999"], [999.9, "1k"], [1000, "1k"], [999950, "1M"], [1e9, "1B"]]) {
    await current.generate("sess-large", "streaming", rate);
    assert.equal(current.display.get("sess-large"), `${text} tok/s`);
  }
  current.setLocale("en-GB");
  assert.match(current.tooltips.get("sess-large"), /Session stats\s+0 turns · — steps/);
  assert.match(current.tooltips.get("sess-large"), /Output speed \(TPS\)\s+—/);
  await current.switchTo("sess-b");
  assert.match(current.tooltips.get("sess-b"), /Session stats\s+0 turns · — steps/);
  assert.equal(current.display.get("sess-a"), "275 tok/s");
  current.setLocale("zh-CN");
  addMessage.run("sess-large", JSON.stringify({ role: "user" }));
  addRequest.run("sess-large", 2_500_000_000, now - 1500, now - 500, 200, "turn-large");
  db.prepare("UPDATE model_usage SET reasoning_tokens = ? WHERE session_id = ?").run(1_200_000, "sess-large");
  await current.generate("sess-large", "final", 2_500_000_000);
  const tooltip = current.tooltips.get("sess-large");
  // 纯文本面板固定 8 行：标题、分隔线、四项统计、空行、面板入口。
  assert.match(tooltip, /会话统计\s+1 轮 1 步/);
  assert.match(tooltip, /模型用时\s+1\.2秒/);
  assert.match(tooltip, /工具调用用时\s+0\.0秒/);
  assert.match(tooltip, /首 token 平均（TTFT）\s+0\.2秒/);
  assert.match(tooltip, /输出速度（TPS）\s+3B tok\/s/);
  assert.match(tooltip, /📊 点击打开监控面板 →$/);
  assert.equal(tooltip.split("\n").length, 8);
  assert.ok(tooltip.length <= 200);

  const localized = await load("3.19.0", "sess-large", "en-US");
  const english = localized.tooltips.get("sess-large");
  assert.match(english, /Session stats\s+1 turn · 1 step/);
  assert.match(english, /Model time\s+1\.2s/);
  assert.match(english, /Tool time\s+0\.0s/);
  assert.match(english, /Avg TTFT\s+0\.2s/);
  assert.match(english, /Output speed \(TPS\)\s+3B tok\/s/);
  assert.match(english, /📊 Open TPS monitor →$/);
  assert.equal(english.split("\n").length, 8);
  assert.ok(english.length <= 200);
  await localized.generate("sess-large", "streaming", 2_500_000_000);
  assert.doesNotMatch(localized.tooltips.get("sess-large"), /Live estimate/);
  assert.equal(localized.tooltips.get("sess-large").split("\n").length, english.split("\n").length);

  addMessage.run("sess-wide", JSON.stringify({ role: "user" }));
  for (let i = 0; i < 8; i++) {
    const at = now - 10_000 + i * 1_100;
    addRequest.run("sess-wide", 300 + 20 * i, at, at + 1_000, i ? 500 : 125_000, "turn-wide");
  }
  db.prepare("UPDATE model_usage SET reasoning_tokens = ? WHERE session_id = ?").run(400, "sess-wide");
  await current.generate("sess-wide", "final", 123.4);
  assert.match(current.tooltips.get("sess-wide"), /会话统计\s+1 轮 8 步/);
  assert.match(current.tooltips.get("sess-wide"), /输出速度（TPS）\s+770 tok\/s/);
  current.setLocale("en-US");
  assert.match(current.tooltips.get("sess-a"), /Session stats\s+2 turns · 4 steps/);
  assert.match(current.tooltips.get("sess-a"), /Model time\s+1\.5s/);
  const wide = current.tooltips.get("sess-wide");
  assert.match(wide, /Session stats\s+1 turn · 8 steps/);
  assert.match(wide, /Model time\s+2m 17s/);
  assert.match(wide, /Tool time\s+0\.0s/);
  assert.match(wide, /Avg TTFT\s+16\.1s/);
  assert.match(wide, /Output speed \(TPS\)\s+770 tok\/s/);
  assert.match(wide, /📊 Open TPS monitor →$/);
  assert.equal(wide.split("\n").length, 8);
  assert.ok(wide.length <= 200);

  const system = await load("3.18.2", "sess-b", null);
  assert.equal(system.display.get("sess-b"), "113 tok/s");
});
