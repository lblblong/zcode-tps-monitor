# ZCode TPS Monitor

[简体中文](README.md) · **[English](README.en.md)**

A minimal token rate monitor for ZCode Desktop. It shows the current session's
`tok/s` at the bottom of the composer and a whole-turn statistics card on hover.
Remote workspaces such as WSL are bridged through a local-only data service. It
ships no command directory, MCP server, or standalone dashboard.

## Features

- **Composer status.** Shows ZCode's live estimate while generating and the
  current turn's weighted average when it finishes. Falls back to the most recent
  saved segment while the turn has no valid sample.
- **Hover card.** Shows the session's turn/step counts, model time, tool time,
  average TTFT, and whole-turn output speed (TPS).
- **Remote workspaces (WSL).** When the desktop runs on Windows and the session
  runs in WSL, a hook on the session host keeps a read-only data service running
  on `127.0.0.1` and the extension polls it once a second to fill in the composer
  status and card for remote sessions.
- **One refresh command.** Clicking the composer status refreshes the current
  session's hover statistics. ZCode's `composer.status` slot must target a
  command, so this is the only command the plugin exposes.
- **Chinese and English UI.** The card follows the ZCode interface language.

## Requirements

- **ZCode Desktop 3.18.2 or later.**
- **Node.js 22.13 or later on `PATH`.** The extension uses `node:sqlite` to read
  ZCode's usage database in read-only mode.

## Install

```text
/plugin marketplace add lblblong/zcode-tps-monitor
/plugin install zcode-tps-monitor@tps-local-marketplace
```

You can also open **Settings → Plugins → Create → Add marketplace**, enter
`lblblong/zcode-tps-monitor`, install **ZCode TPS Monitor**, and restart ZCode.

## Usage

Send a request after installing. The waveform and rate appear at the bottom of
the composer; hover over them for the current turn's statistics.

The composer status shows:

- ZCode's live estimate while generating
- the current turn's weighted average after completion
- the most recent saved segment when the turn has no valid sample

## Remote workspaces (WSL)

With the desktop on Windows and sessions in WSL, ZCode registers only local
workspace sessions with the desktop extension host: remote sessions produce no
generation events and the usage database cannot be opened from the desktop. The
plugin therefore works in two parts:

- **Session host (WSL).** On each prompt, the single `UserPromptSubmit` hook
  makes sure the data service is running. The service listens on
  `127.0.0.1:7423` only and serves a read-only `GET /api/sessions`. The hook does
  not read stdin, print anything, or inject content into the model context.
- **Desktop (Windows).** The extension polls that endpoint once a second and
  writes each remote session's whole-turn statistics into the composer status
  and hover card. Windows reaches the same port in WSL through localhost
  forwarding, so no addresses or paths need configuring.

**Install the plugin on both sides**: the hook comes from the session host and
the extension from the desktop. When no data service is reachable, the extension
falls back to the local usage database. The bridge is on by default under WSL
and can be overridden:

| Variable | Effect |
| --- | --- |
| `TPS_BRIDGE` | `0` / `off` disables the bridge: the hook starts nothing and the desktop reads the local database only. `1` / `on` forces it on. |
| `TPS_BRIDGE_PORT` | Data service port, default `7423`. |
| `TPS_BRIDGE_URL` | Desktop polling URL, default `http://127.0.0.1:<port>`. |
| `ZCODE_USAGE_DB` | Usage database path, default `~/.zcode/cli/db/db.sqlite`. |

The usage database records a request only once it completes, so remote sessions
have no live estimate: while generating, the status shows the last completed
request.

## Rate calculations

| Metric | Calculation |
| --- | --- |
| Composer `tok/s` | Live estimate while generating; current turn's average after completion. |
| Model time | Sum of each step's time to first token plus decode time. |
| Tool time | Gaps between adjacent steps: previous step completion to the next step's request start. |
| Average TTFT | Average time to first token across the turn's steps. |
| Output speed (TPS) | Total provider-reported output tokens from valid steps divided by their combined decode time. Provider output already includes reasoning tokens, so reasoning is not added again. |

Steps with less than 200 ms of net generation do not contribute to TPS. All
`tok/s` values are rounded to integers; large values use `k/M/B` abbreviations
without decimal places.

## Data and permissions

- Opens `~/.zcode/cli/db/db.sqlite` in read-only mode and never writes to the
  ZCode database. `ZCODE_USAGE_DB` can override the path.
- Saves completed per-session rates in the plugin data directory
  (`rates/<session-id>.json`).
- Includes exactly one minimal `UserPromptSubmit` hook: it only checks and
  starts the bridge data service on the session host, reads no stdin, prints
  nothing, and injects nothing into the model context.
- Includes no slash-command directory, MCP server, or dashboard; `refresh`
  exists only because `composer.status` requires a command target.
- Makes no outbound network requests: the bridge only connects to local
  `127.0.0.1`.

## Development

```bash
git clone https://github.com/lblblong/zcode-tps-monitor.git
cd zcode-tps-monitor
node --test
```

The current suite passes 27/27. Plugin layout:

```text
plugins/zcode-tps-monitor/
├── .zcode-plugin/plugin.json  # extension manifest, command, composer.status slot
├── extension.mjs              # composer status, hover card, bridge polling
├── hooks/
│   ├── hooks.json             # the single UserPromptSubmit hook
│   └── prompt-submit.mjs      # keeps the data service running; no output
└── scripts/
    ├── token-rate.mjs         # usage database query and whole-turn stats
    ├── data-server.mjs        # bridge data service (127.0.0.1 only)
    └── lib/
        ├── bridge.mjs         # shared flags, process spawn, fetch
        └── session.mjs        # session-state compatibility layer
```

## License

MIT © 2026 shy3130
