# Changelog

All notable changes to **Antigravity Telemetry Exporter** will be documented in this file.

## [0.1.0] - 2026-11-28

### Added
- Local Antigravity telemetry reader supporting IDE and CLI data roots (`auto`, `ide`, `cli`, `all`) with SQLite and protobuf decoding.
- Live 5h/7d quota polling from the local Antigravity Language Server.
- Compact status bar HUD displaying indexed sessions, turns, and live quota with quick actions.
- 3-file RFC 4180 CSV and JSON exporters (`turns`, `sessions`, `quota_snapshots`).
- VS Code commands: `Export Telemetry`, `Refresh Now`, and `Status Check`.
- Extension configuration settings and programmatic API (`getSnapshot`, `getQuota`, `refresh`, `exportNow`).
