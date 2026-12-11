#!/usr/bin/env node
// 桥接数据服务:跑在会话主机(WSL 等)上,只监听 127.0.0.1,供桌面端扩展取数。
//   GET /api/sessions   近 24 小时每个会话的最新一轮统计(泳道)
// 用法:
//   node scripts/data-server.mjs [--port 7423] [--idle-exit 30]
// 空闲自退:连续无请求超过该分钟数就退出(0 = 不自退)。钩子拉起的实例见 lib/bridge.mjs。

import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { querySessions } from "./token-rate.mjs";

const args = process.argv.slice(2);
const arg = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const PORT = Number(arg("--port")) || 7423;
const IDLE_EXIT_MIN = arg("--idle-exit") === undefined ? 180 : Number(arg("--idle-exit")) || 0;
const HOST = "127.0.0.1";

// PID 文件:供桥接(lib/bridge.mjs)探测服务是否在跑;TPS_DATA_SERVER_PID 可覆盖(测试)
const PID_FILE = process.env.TPS_DATA_SERVER_PID || path.join(os.homedir(), ".zcode", "tps-monitor.data-server.pid");

function sendJson(res, status, payload) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(payload));
}

let lastRequestAt = Date.now();
const server = http.createServer((req, res) => {
  lastRequestAt = Date.now();
  try {
    const url = new URL(req.url, `http://${HOST}`);
    if (url.pathname === "/api/sessions") {
      const data = querySessions();
      sendJson(res, 200, { ts: Date.now(), total: data.total ?? data.sessions.length, sessions: data.sessions });
      return;
    }
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("not found");
  } catch (error) {
    sendJson(res, 500, { error: error instanceof Error ? error.message : String(error) });
  }
});

function writePid() {
  try {
    fs.mkdirSync(path.dirname(PID_FILE), { recursive: true });
    fs.writeFileSync(PID_FILE, String(process.pid));
  } catch {}
}
function cleanup() {
  try {
    if (fs.existsSync(PID_FILE) && fs.readFileSync(PID_FILE, "utf8").trim() === String(process.pid)) {
      fs.unlinkSync(PID_FILE);
    }
  } catch {}
}
// 端口被占(EADDRINUSE)等监听失败:说清楚原因就退出,不留下半启动的进程
server.on("error", (error) => {
  console.error(`[zcode-tps-monitor] 数据服务启动失败: ${error.message}`);
  process.exit(1);
});
process.on("SIGINT", () => process.exit(0));
process.on("SIGTERM", () => process.exit(0));
process.on("exit", cleanup);

server.listen(PORT, HOST, () => {
  console.log(`[zcode-tps-monitor] 数据服务已启动: http://${HOST}:${PORT}`);
  if (IDLE_EXIT_MIN > 0) console.log(`[zcode-tps-monitor] ${IDLE_EXIT_MIN} 分钟无访问将自动退出`);
  writePid();
});

// 空闲自退巡检:取空闲阈值的一半作为巡检间隔(夹紧在 1s~60s)
if (IDLE_EXIT_MIN > 0) {
  const tick = Math.min(60000, Math.max(1000, (IDLE_EXIT_MIN * 60 * 1000) / 2));
  const timer = setInterval(() => {
    if (Date.now() - lastRequestAt > IDLE_EXIT_MIN * 60 * 1000) {
      server.close(() => process.exit(0));
      setTimeout(() => process.exit(0), 2000).unref();
    }
  }, tick);
  timer.unref();
}
