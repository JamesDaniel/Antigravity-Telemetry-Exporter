# Telemetry Readers (`src/telemetry/`)

Place small, single-purpose telemetry reader modules here when implementing features.

Suggested split (keep each module focused and ~50–200 lines):
- `roots.js` — discover IDE/CLI data roots (`~/.gemini/antigravity`, `~/.gemini/antigravity-cli`)
- `protobuf.js` — binary protobuf wire decoder helpers
- `sqliteReader.js` — read-only `node:sqlite` / WAL queries
