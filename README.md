# Antigravity Telemetry Exporter

Read local Antigravity telemetry, monitor live session/turn counts and quota status in the status bar, and export structured telemetry bundles to **CSV** or **JSON**.

## Features

- **Local Telemetry Indexing:** Automatically discovers and reads local Antigravity IDE and CLI data roots (`auto`, `ide`, `cli`, or `all`).
- **Dashboard (status bar button):** Click `AG Exporter` in the status bar (or run **Open Dashboard**) to open a webview where you can:
  - Browse recent conversations, filter by text, and filter by a specific day with a date picker (future dates are blocked).
  - Export the telemetry bundle for all conversations, one day, or a single conversation (+ its subagents) as CSV or JSON.
  - See a **pay-as-you-go price estimate** for a single conversation, broken down per model (including subagents and mid-conversation model switches).
- **Pay-as-you-go Price Estimate:** Cost is estimated from telemetry token counts (uncached input, cached input, output incl. thinking) × editable per-1M-token prices per model.
  - Defaults are seeded from the example GCP Vertex AI billing export (EUR). Models without a price show `Set prices` and are never silently priced.
  - **Fetch Free Prices** pulls public USD prices (no API key) from LiteLLM's GitHub pricing file, falling back to OpenRouter. The source URL is shown.
  - **Fetch FX Rate** pulls ECB reference rates (no API key) from Frankfurter so prices can be converted between USD/EUR/GBP. These are approximations, not GCP's exact billing FX rate.
  - Estimates are approximate; internal/preview model names may not appear in public price lists, so edit those prices manually.
- **3-File Export Bundle (CSV or JSON):**
  - `turns.csv` / `turns.json` — Per-turn token usage (cached/non-cached input, output, thinking, response, context size, compactions, subagent flags, and timestamps).
  - `sessions.csv` / `sessions.json` — Per-conversation rollups (nesting depth, subagent role, model, token totals, cache rate, tool calls, commands, file reads/writes, and optional titles).
  - `quota_snapshots.csv` / `quota_snapshots.json` — Live 5-hour / 7-day quota snapshots polled from the local Antigravity Language Server.
- **Programmatic API:** Exposes `getSnapshot()`, `getQuota()`, `refresh()`, and `exportNow(options)` from the activated extension for scripts or other extensions.

## Commands

Open the Command Palette (`Ctrl+Shift+P` / `Cmd+Shift+P`) and run:

- **`Antigravity Telemetry Exporter: Open Dashboard`** — Open the dashboard webview (also opened by the status bar button).
- **`Antigravity Telemetry Exporter: Export Telemetry`** — Pick CSV or JSON and a target folder to write the 3-file telemetry bundle.
- **`Antigravity Telemetry Exporter: Refresh Now`** — Re-scan local Antigravity roots and refresh live quota data.
- **`Antigravity Telemetry Exporter: Status Check`** — Show discovered data roots, indexed session/turn counts, and live quota connection status.

## Extension Settings

| Setting | Default | Description |
| --- | --- | --- |
| `antigravityTelemetryExporter.enabled` | `true` | Enable background telemetry collection and status bar updates. |
| `antigravityTelemetryExporter.dataSource` | `"auto"` | Which local Antigravity data roots to read (`auto`, `ide`, `cli`, `all`). |
| `antigravityTelemetryExporter.exportFormat` | `"csv"` | Default 3-file export format (`csv` or `json`). |
| `antigravityTelemetryExporter.exportDirectory` | `""` | Default output folder for telemetry exports. Leave blank to prompt each time. |
| `antigravityTelemetryExporter.includeTitles` | `true` | Include conversation titles in exported sessions data. |
| `antigravityTelemetryExporter.enableQuotaPolling` | `true` | Poll the local Antigravity Language Server for live 5h/7d quota snapshots. |
| `antigravityTelemetryExporter.quotaRefreshIntervalSeconds` | `60` | Interval in seconds between live quota snapshot checks (`15`–`3600`). |
| `antigravityTelemetryExporter.sqlitePath` | `""` | Optional custom path to the `sqlite3` CLI fallback binary. |

## Design Philosophy

- **Stay within the extension's scope:** Do the best job possible with what this extension directly controls and keep the implementation simple.
- **Don't work around upstream limits:** If external systems (such as Antigravity's local SQLite databases or Language Server RPCs) return incomplete data or lack certain fields (for example, unavailable quota snapshots), export what is genuinely available rather than fabricating data or over-engineering client-side hacks. Fixes for limitations in external interfaces belong in those interfaces, not the client.
- **Fail safely at external boundaries:** Use defensive parsing and error handling around filesystem reads, SQLite locks/schema differences, binary protobuf blobs, timestamps, and loopback RPC responses so unexpected or incomplete external input never crashes the extension.

## Known Caveats

- **Cost estimates are approximate:** They use public/editable per-token prices, not your actual invoice. Prices fetched from the internet are USD list prices; GCP regional pricing and its FX rate differ slightly.
- **Day filtering uses the conversation's last-modified time:** Historical turns only have a session-level timestamp, so a conversation spanning several days is attributed to the day it was last active.
- **Network use:** Only when you click **Fetch Free Prices** / **Fetch FX Rate** (GitHub raw, OpenRouter, Frankfurter). No API keys are used or stored.
- **Substring-based activity counts:** Session activity metrics in `sessions.csv` / `sessions.json` (`executed_commands`, `subagents_invoked`, `web_requests`, `analyzed_images`, `files_read_count`, `files_modified_count`) are derived by matching tool and media keywords (such as `run_command`, `invoke_subagent`, `search_web`, `read_file`, or `image/`) inside `steps.step_payload`. If those terms appear in code, file contents, or prose discussed during a chat, they can be counted as actions taken during that session even if those actions did not actually occur.

## Development

```bash
npm test              # Run unit tests
npm run lint:syntax   # Check syntax across src/
npm run package       # Build a .vsix package
```

See [ARCHITECTURE.md](https://github.com/JamesDaniel/Antigravity-Telemetry-Exporter/blob/main/ARCHITECTURE.md) for module boundaries and conventions.

## License

Licensed under the [MIT License](LICENSE). See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for attribution of code adapted from reference repositories.
