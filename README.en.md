<img src="assets/icon.png" align="right" width="72" alt="ZCode TPS Monitor icon">

# ZCode TPS Monitor

[简体中文](README.md) · **[English](README.en.md)**

[![CI](https://github.com/lblblong/zcode-tps-monitor/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/lblblong/zcode-tps-monitor/actions/workflows/ci.yml)
[![GitHub Release](https://img.shields.io/github/v/release/lblblong/zcode-tps-monitor)](https://github.com/lblblong/zcode-tps-monitor/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

**A session token rate monitor for ZCode Desktop.** See live `tok/s` for the current session at the bottom of the composer. Hover to view turn statistics, or click to open the multi-session dashboard.

[Installation and updates](#installation-and-updates) · [Usage](#usage) · [Rate calculations](#rate-calculations) · [Configuration](#configuration) · [Development and contributing](#development-and-contributing)

## Features

- **Native composer status.** See the estimated rate during generation and the current turn's average once it completes; before the turn has a valid sample, the composer shows the most recent segment's saved rate. Completed rates are saved per session and restored when you switch sessions or restart ZCode.
- **Hover statistics.** View the session's turn and step counts, model time, tool time, average TTFT, and whole-turn output speed (TPS).
- **Multi-session dashboard.** See sessions from the last 24 hours, cumulative usage, and rate charts. Select a session to pin its details, or return to following the latest session. The dashboard supports light and dark themes.
- **Chinese and English.** The tooltip and built-in dashboard follow the ZCode interface language and update immediately when it changes. Choose **System default** in ZCode to follow the operating system language.

## Screenshots

### ZCode composer toolbar

The **waveform and `tok/s`** sit at the bottom of the ZCode composer, to the left of the context usage indicator. Hover to see statistics for the current turn.

[![ZCode conversation, full composer, and English TPS tooltip](assets/tps-hover-en.png)](assets/tps-hover-en.png)

[View the full ZCode window](assets/tps-window-en.jpg)

<details>
<summary>View the Chinese interface</summary>

[![ZCode conversation, full composer, and Chinese TPS tooltip](assets/tps-hover-zh.png)](assets/tps-hover-zh.png)

[View the full ZCode window](assets/tps-window-zh.jpg)

</details>

### Multi-session dashboard

| Chinese dashboard | English dashboard |
| --- | --- |
| [![Chinese TPS dashboard in ZCode](assets/tps-dashboard-zh.png)](assets/tps-dashboard-zh.png) | [![English TPS dashboard in ZCode](assets/tps-dashboard-en.png)](assets/tps-dashboard-en.png) |

The dashboard screenshots use demo data. Click an image to enlarge it.

## Installation and updates

### Requirements

- **ZCode Desktop 3.18.2 or later**.
- The CLI, hooks, and MCP server use Node.js on your `PATH`. **Node.js 22.13 or later** is recommended for direct access to `node:sqlite`. [Node.js SQLite documentation](https://nodejs.org/api/sqlite.html)

### Install

Open a workspace in ZCode and run the following commands in a session to install the plugin at user scope.

```text
/plugin marketplace add lblblong/zcode-tps-monitor#wsl-bridge
/plugin install zcode-tps-monitor@tps-local-marketplace
```

You can also go to **Settings → Plugins → Create → Add marketplace**, enter `lblblong/zcode-tps-monitor#wsl-bridge`, and install **ZCode TPS Monitor**. [ZCode plugin documentation](https://zcode.z.ai/en/docs/plugin)

### Update

Refresh the GitHub marketplace source, then update the installed plugin.

```text
/plugin marketplace update tps-local-marketplace
/plugin update zcode-tps-monitor@tps-local-marketplace
```

Restart ZCode to load the new version. See [GitHub Releases](https://github.com/lblblong/zcode-tps-monitor/releases) and the [changelog](CHANGELOG.md) for changes.

## Usage

Send a request after installation. The rate appears next to the waveform at the bottom of the composer. Hover for statistics, or click the waveform or rate to open the built-in dashboard.

| Action | Command |
| --- | --- |
| View a snapshot of application TPS and system resources | `/tps` |
| Sample application TPS for 10 seconds | `/tps 10` |
| Check Node.js, the usage database, and session state | `/tps-doctor` |
| Open the standalone dashboard in a browser | `/zcode-tps-monitor:dashboard` |

You can also call `/tps` and `/tps-doctor` by their full names, `/zcode-tps-monitor:tps` and `/zcode-tps-monitor:tps-doctor`.

### Rate calculations

| Metric | How it is calculated |
| --- | --- |
| Composer `tok/s` | During generation, the live estimate reported by ZCode. Once the request completes, the current turn's average, matching the tooltip's “Output speed (TPS)”. Before the turn has a valid sample, the composer falls back to the most recent segment's saved rate. |
| Time to first token and net generation | Time to first token measures the delay from the start of the first request segment to its first token. Net generation adds the time from the first token to completion for each segment. Durations under one second are displayed in milliseconds. |
| Total time | Usually measured from the turn's prompt until the last segment completes. Includes the initial wait for the first token and time spent running tools between segments. |
| Peak and average | A segment's rate is its output plus reasoning tokens divided by its net generation time in seconds. The peak is the highest valid segment rate. The average divides the total tokens from valid segments by their combined net generation time. |

Peak and average rates use valid segments with at least **200 ms** of net generation. Shorter segments still contribute to the segment and token counts and to measurable net generation time. All `tok/s` values are rounded to integers, including `k/M/B` abbreviations, which carry no decimal places. Calculations use the original values. Peak, average, and sparkline details remain available in the dashboard and `/tps` output.

## Configuration

- **Usage database.** The plugin reads `~/.zcode/cli/db/db.sqlite` in read-only mode by default. Set `ZCODE_USAGE_DB` to use a different database from the CLI.
- **Manual report formatting.** Adjust `statsFormat` in `~/.zcode/tps-monitor.config.json`. [Plugin configuration (Chinese)](plugins/zcode-tps-monitor/README.md#配置)
- **Application TPS.** Set `metrics_url` in the ZCode plugin settings to use a JSON endpoint that reports TPS, latency, and error rates. Leave it blank to use demo data. Agents can get these metrics through the `tps_snapshot` and `tps_watch` MCP tools.

## FAQ

**Why does the composer show `— tok/s`?** The current session has no saved rate. Send a request and the indicator will update when it receives rate data.

**Does the composer match the tooltip's output speed?** Yes. The tooltip's “Output speed (TPS)” is the weighted average of the turn's valid segments, and the idle composer shows the same value. During generation, the composer shows the live estimate. For a brief moment before statistics load, or when the turn has no valid sample, the composer falls back to the most recent segment's saved rate.

**Why is the indicator missing after installation?** Check the ZCode version and make sure the plugin is enabled. Restart ZCode and send a new request. Run `/tps-doctor` to check the environment.

**Why does the composer stay at `— tok/s` in a WSL remote workspace?** When ZCode Desktop runs on Windows and the sessions run in WSL, only local workspace sessions are registered with extensions. Remote sessions rely on the bridge: the hooks in WSL start the dashboard server, and the desktop extension polls it once a second and shows each session's rate. The bridge is on by default under WSL, and the plugin has to be installed on both the WSL and Windows sides; it takes effect after the next message. There is no live estimate: the composer shows the average of the turn's completed segments, falling back to the most recent segment when the turn has no valid sample yet. Set `TPS_BRIDGE=0` to turn the bridge off.

## Development and contributing

```bash
git clone --branch wsl-bridge https://github.com/lblblong/zcode-tps-monitor.git
cd zcode-tps-monitor
node --test
```

CI runs the tests on macOS, Windows, and Linux with Node.js 22 and 24. For local debugging, add the repository root as a local directory in the ZCode marketplace. The [plugin development guide (Chinese)](plugins/zcode-tps-monitor/README.md) covers the directory layout, CLI commands, and dashboard debugging.

Issues and pull requests are welcome. Include your ZCode, plugin, and Node.js versions along with steps to reproduce the problem. [Report an issue](https://github.com/lblblong/zcode-tps-monitor/issues)

## License

[MIT](LICENSE) © 2026 shy3130
