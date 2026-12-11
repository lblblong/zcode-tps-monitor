# ZCode TPS Monitor

**[简体中文](README.md)** · [English](README.en.md)

ZCode 桌面端的最小化 Token 速率监控：在输入框底部显示当前会话的 `tok/s`，悬停查看本轮统计；WSL 等远程工作区通过一个只监听本机的数据服务桥接。不包含斜杠命令目录、MCP server 或独立监控大屏。

## 功能

- **底栏速率。** 生成中显示 ZCode 上报的实时估算，完成后显示本轮均速；本轮还没有有效样本时回退到最近一段的保存读数。
- **悬停卡片。** 显示会话轮数与步数、模型用时、工具调用用时、首 token 平均延迟（TTFT）和整轮输出速度（TPS）。
- **远程工作区（WSL）。** 桌面端在 Windows、会话在 WSL 时，会话主机上的钩子确保一个只读数据服务在运行（仅监听 `127.0.0.1`），扩展按秒轮询它，把远端会话的底栏和卡片补齐。
- **一个刷新命令。** 点击底栏状态位会刷新当前会话的悬停统计。ZCode 的 `composer.status` 槽位必须绑定一个命令，所以这是插件里唯一保留的命令。
- **中英文界面。** 卡片跟随 ZCode 界面语言切换。

## 环境要求

- **ZCode 桌面端 3.18.2 或更高版本。**
- **`PATH` 上的 Node.js 22.13 或更高版本。** 扩展通过 `node:sqlite` 只读查询 ZCode 的 usage 数据库。

## 安装

```text
/plugin marketplace add lblblong/zcode-tps-monitor
/plugin install zcode-tps-monitor@tps-local-marketplace
```

也可以在 **设置 → 插件 → 创建 → 添加插件市场** 中填入 `lblblong/zcode-tps-monitor`，安装 **ZCode TPS Monitor**，然后重启 ZCode。

## 使用

安装后发起一条请求。输入框底部的波形旁会显示速率；悬停查看本轮统计。

底栏状态位的显示规则：

- 生成中：ZCode 上报的实时估算
- 完成后：本轮有效段的加权均速
- 本轮没有有效样本：最近一段的保存读数

## 远程工作区（WSL）

桌面端在 Windows、会话在 WSL 时，ZCode 只把本地工作区的会话登记给桌面端的扩展：远端会话既没有生成事件，usage 数据库也无法从桌面端打开。插件改由两段配合：

- **会话主机（WSL）**：每次提问时，唯一的 `UserPromptSubmit` 钩子确认数据服务在运行。服务只监听 `127.0.0.1:7423`，提供只读的 `GET /api/sessions`。钩子不读 stdin、不输出、不往模型上下文里注入内容。
- **桌面端（Windows）**：扩展按秒轮询该接口，把远端会话的整轮统计写进底栏和悬停卡片。Windows 经 localhost 转发访问 WSL 里的同一端口，两端不需要任何地址配置。

**两侧都要安装本插件**：钩子来自会话主机一侧，扩展来自桌面端一侧。探不到数据服务时，扩展退回只读本机 usage 数据库。桥接在 WSL 里默认开启，可用环境变量显式开关：

| 环境变量 | 作用 |
| --- | --- |
| `TPS_BRIDGE` | `0` / `off` 关闭桥接：钩子不拉起服务，桌面端只读本机库。`1` / `on` 强制开启。 |
| `TPS_BRIDGE_PORT` | 数据服务端口，默认 `7423`。 |
| `TPS_BRIDGE_URL` | 桌面端取数地址，默认 `http://127.0.0.1:<端口>`。 |
| `ZCODE_USAGE_DB` | usage 数据库路径，默认 `~/.zcode/cli/db/db.sqlite`。 |

usage 库只在一段请求完成后才记一行，所以远端会话没有流式估算：生成中显示的是最近一次已完成请求的读数。

## 统计口径

| 字段 | 计算方式 |
| --- | --- |
| 底栏 `tok/s` | 生成中显示实时估算；完成后显示本轮均速。 |
| 模型用时 | 各段首 token 等待时间与解码时间之和。 |
| 工具调用用时 | 相邻两段之间的空档：上一段完成到下一条请求开始。 |
| 首 token 平均（TTFT） | 本轮各段首字延迟的平均值。 |
| 输出速度（TPS） | 有效段的 provider `output_tokens` 总数除以这些段的解码时间总和。`output_tokens` 已包含思考 token，不再重复相加。 |

净生成时间不足 200 ms 的段不参与 TPS 计算。所有 `tok/s` 展示均四舍五入为整数，较大数值使用 `k/M/B` 缩写且不带小数位。

## 数据与权限

- 以只读方式打开 `~/.zcode/cli/db/db.sqlite`，不写入 ZCode 数据库；可用 `ZCODE_USAGE_DB` 指定其他路径。
- 已完成的会话速率保存在插件数据目录的 `rates/<session-id>.json`。
- 只包含一个极小的 `UserPromptSubmit` 钩子：仅在会话主机上检查并拉起桥接数据服务，不读 stdin、不输出、不注入模型上下文。
- 不包含斜杠命令目录、MCP server 或监控大屏；`refresh` 只用于满足 `composer.status` 的点击目标要求。
- 不访问外部网络：桥接只连本机 `127.0.0.1`。

## 开发

```bash
git clone https://github.com/lblblong/zcode-tps-monitor.git
cd zcode-tps-monitor
node --test
```

当前测试 27/27 通过。插件结构：

```text
plugins/zcode-tps-monitor/
├── .zcode-plugin/plugin.json  # 扩展清单、唯一命令与 composer.status 槽位
├── extension.mjs              # 底栏与悬停卡片；桥接轮询
├── hooks/
│   ├── hooks.json             # 唯一的 UserPromptSubmit 钩子
│   └── prompt-submit.mjs      # 确认数据服务在跑；不读 stdin、不输出
└── scripts/
    ├── token-rate.mjs         # usage 数据库查询与整轮统计
    ├── data-server.mjs        # 桥接数据服务（只监听 127.0.0.1）
    └── lib/
        ├── bridge.mjs         # 两端共用的桥接开关、拉起服务、取数
        └── session.mjs        # 会话状态兼容层
```

## 许可证

[MIT](LICENSE) © 2026 shy3130
