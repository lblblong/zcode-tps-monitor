#!/usr/bin/env node
// UserPromptSubmit hook:只做一件事——在会话主机(WSL 等)上确保桥接数据服务在运行。
// 不读 stdin、不输出任何内容,不往模型上下文里注入东西。
import { ensureBridge } from "../scripts/lib/bridge.mjs";

try {
  ensureBridge();
} catch {}
