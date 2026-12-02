# Changelog

All notable changes to **Antigravity Telemetry Exporter** will be documented in this file.

## [Unreleased]

### Added
- Dashboard webview (status bar button / `Open Dashboard` command) with conversation list, text and date-picker filtering, and CSV/JSON export for all conversations, a single day, or a single conversation tree.
- Pay-as-you-go price estimate per conversation (including subagents and model switches) with editable per-1M-token prices, defaults from the example GCP billing export, **Fetch Free Prices** (LiteLLM / OpenRouter, no API key) and **Fetch FX Rate** (ECB via Frankfurter, no API key).

### Changed
- Status bar item is now a plain button that opens the dashboard (no hover details).

## [0.1.0] - 2026-11-28

### Added
- Local Antigravity telemetry reader supporting IDE and CLI data roots (`auto`, `ide`, `cli`, `all`) with SQLite and protobuf decoding.
- Live 5h/7d quota polling from the local Antigravity Language Server.
- Compact status bar HUD displaying indexed sessions, turns, and live quota with quick actions.
- 3-file RFC 4180 CSV and JSON exporters (`turns`, `sessions`, `quota_snapshots`).
- VS Code commands: `Export Telemetry`, `Refresh Now`, and `Status Check`.
- Extension configuration settings and programmatic API (`getSnapshot`, `getQuota`, `refresh`, `exportNow`).
