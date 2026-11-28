# Exporters (`src/exporters/`)

Place small, single-purpose export formatters and output sinks here when implementing features.

Suggested split (keep each module focused and ~50–200 lines):
- `jsonExporter.js` — serialize normalized telemetry snapshots to JSON
- `csvExporter.js` — serialize tabular session/token summaries to CSV
- `fileSink.js` — write exported payloads safely to disk
