# Telemetry Readers (`src/telemetry/`)

Place small, single-purpose telemetry/quota reader modules here when implementing features.

Suggested split (keep each module focused and ~50–200 lines):
- `roots.js` — discover IDE/CLI data roots (`~/.gemini/antigravity`, `~/.gemini/antigravity-cli`)
- `protobuf.js` — binary protobuf wire decoder helpers
- `sqliteReader.js` — read-only SQLite / WAL queries
- `quotaClient.js` — local loopback IPC client for Language Server quota state
