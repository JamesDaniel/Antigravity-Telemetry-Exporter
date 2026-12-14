const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createTurnTimestampStore } = require('../src/telemetry/turnTimestampStore');
const { createTelemetryWatchers } = require('../src/telemetry/watchers');

test('turnTimestampStore records live timestamps, persists atomically, and falls back for historical turns', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-ts-store-'));
  try {
    const store = createTurnTimestampStore(dir, { debounceMs: 5000 });
    const iso = '2026-11-28T19:00:00.000Z';
    store.recordLiveTurn('conv-a', 0, iso);
    // Re-recording the same turn keeps original timestamp
    store.recordLiveTurn('conv-a', 0, '2026-11-28T19:05:00.000Z');
    store.flush();

    const reloaded = createTurnTimestampStore(dir);
    assert.deepEqual(
      reloaded.resolveTurnTimestamp('conv-a', 0, '2026-11-28T18:00:00.000Z'),
      { observedAtUtc: iso, timestampSource: 'live' }
    );
    assert.deepEqual(
      reloaded.resolveTurnTimestamp('conv-a', 1, '2026-11-28T18:00:00.000Z'),
      { observedAtUtc: '2026-11-28T18:00:00.000Z', timestampSource: 'session_mtime' }
    );

    store.dispose();
    reloaded.dispose();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('createTelemetryWatchers debounces conversation .db-wal changes and ignores unrelated files', async () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-watch-test-'));
  const convDir = path.join(rootDir, 'conversations');
  fs.mkdirSync(convDir, { recursive: true });

  const events = [];
  const watcher = createTelemetryWatchers(
    [{ id: 'ide', rootDir, convDir }],
    {
      convDebounceMs: 40,
      summaryDebounceMs: 40,
      onChange: (ev) => events.push(ev)
    }
  );

  try {
    fs.writeFileSync(path.join(convDir, 'ignore.txt'), 'nope');
    fs.writeFileSync(path.join(convDir, 'abc.db-shm'), 'shm-should-be-ignored');
    fs.writeFileSync(path.join(rootDir, 'conversation_summaries.db-shm'), 'shm-should-be-ignored');
    fs.writeFileSync(path.join(convDir, 'abc.db-wal'), '1');
    fs.writeFileSync(path.join(convDir, 'abc.db-wal'), '12');
    fs.writeFileSync(path.join(convDir, 'def.db-wal'), '99');

    await new Promise((r) => setTimeout(r, 150));

    assert.equal(events.length, 1);
    assert.equal(events[0].kind, 'conversation');
    assert.equal(events[0].filename, 'def.db-wal');
    assert.deepEqual(events[0].filenames.slice().sort(), ['abc.db-wal', 'def.db-wal']);
  } finally {
    watcher.dispose();
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});
