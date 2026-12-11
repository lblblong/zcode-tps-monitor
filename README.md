# ZCode TPS Monitor

**[简体中文](README.md)** · [English](README.en.md)

ZCode 桌面端的最小化 Token 速率监控：在输入框底部显示当前会话的 `tok/s`，悬停查看本轮统计。不包含命令目录、钩子、MCP server 或独立监控大屏。

## 功能

- **底栏速率。** 生成中显示 ZCode 上报的实时估算，完成后显示本轮均速；本轮还没有有效样本时回退到最近一段的保存读数。
- **悬停卡片。** 显示会话轮数与步数、模型用时、工具调用用时、首 token 平均延迟（TTFT）和整轮输出速度（TPS）。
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
- 不包含 hooks、MCP server、斜杠命令或监控大屏。
- 不发起外部网络请求。
- 唯一保留的命令 `refresh` 只用于满足 `composer.status` 的点击目标要求。

## 开发

```bash
git clone https://github.com/lblblong/zcode-tps-monitor.git
cd zcode-tps-monitor
node --test
```

当前测试 24/24 通过。插件结构：

```text
plugins/zcode-tps-monitor/
├── .zcode-plugin/plugin.json  # 扩展清单、唯一命令与 composer.status 槽位
├── extension.mjs              # 底栏与悬停卡片
├── scripts/token-rate.mjs     # usage 数据库查询与整轮统计
└── scripts/lib/session.mjs    # 会话状态兼容层
```

## 许可证

[MIT](LICENSE) © 2026 shy3130
