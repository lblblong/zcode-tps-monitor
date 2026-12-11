# zcode-tps-monitor（精简版）

只在 ZCode 输入框底部显示当前会话的 `tok/s`，悬停显示整轮统计。项目介绍见[仓库 README](../../README.md)。

## 结构

```text
.zcode-plugin/plugin.json  # 扩展清单:唯一命令 refresh + composer.status 槽位
extension.mjs              # 底栏状态与悬停卡片
scripts/token-rate.mjs     # 只读 usage 数据库,计算整轮模型/工具/TTFT/TPS
scripts/lib/session.mjs    # 会话解析与历史状态兼容层
```

## 说明

- `composer.status` 槽位的 `target` 必须是本扩展声明的命令，因此保留了唯一的 `refresh` 命令；点击状态位会重新读取当前会话统计。
- 没有 `commands/` 斜杠命令、`hooks/`、`.mcp.json` 或监控面板。
- 不发起外部网络请求；只读 `~/.zcode/cli/db/db.sqlite`，完成速率保存在插件数据目录的 `rates/`。
- 悬停卡片用纯文本空格对齐：顶部会话轮数/步数，下面四行是模型用时、工具调用用时、首 token 平均（TTFT）和输出速度（TPS）。

## 测试

```bash
node --test
```
