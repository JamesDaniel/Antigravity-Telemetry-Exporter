const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { escapeCsvCell, formatCsvBundle } = require('../src/exporters/csvExporter');
const { formatJsonBundle } = require('../src/exporters/jsonExporter');
const { writeExportBundle } = require('../src/exporters/fileSink');
const {
  collectConversationTreeIds,
  getTopLevelConversations,
  filterSnapshot
} = require('../src/exporters/filter');

const SAMPLE_SNAPSHOT = {
  collectedAtUtc: '2026-11-28T19:00:00.000Z',
  turns: [
    {
      observedAtUtc: '2026-11-28T18:55:00.000Z',
      timestampSource: 'live',
      conversationId: 'conv-1',
      turnIdx: 0,
      modelName: 'gemini-3.8-flash',
      workspace: 'billing-app',
      source: 'ide',
      isSubagent: false,
      nonCachedInput: 1500,
      cachedInput: 22000,
      outputTokens: 450,
      thinkingTokens: 200,
      responseTokens: 250,
      contextTokens: 23500,
      contextCeiling: 256000,
      isCompacted: false,
      compactedAmount: 0
    }
  ],
  sessions: [
    {
      conversationId: 'conv-1',
      parentConversationId: '',
      nestingDepth: 0,
      subagentRole: '',
      workspace: 'billing-app',
      workspacePaths: ['/home/james/billing-app'],
      source: 'ide',
      title: 'Fix "CSV", quotes\nand newlines',
      lastModifiedUtc: '2026-11-28T18:55:00.000Z',
      calls: 1,
      modelName: 'gemini-3.8-flash',
      totalNonCachedInput: 1500,
      totalCachedInput: 22000,
      totalOutput: 450,
      totalThinking: 200,
      totalResponse: 250,
      peakContext: 23500,
      compactionsCount: 0,
      cacheVolumeRate: 93.6,
      userPrompts: 1,
      assistantResponses: 1,
      totalToolCalls: 2,
      executedCommands: 1,
      subagentsInvoked: 0,
      webRequests: 0,
      analyzedImages: 0,
      filesReadCount: 1,
      filesModifiedCount: 1
    }
  ],
  quotaSnapshots: [
    {
      capturedAtUtc: '2026-11-28T19:00:00.000Z',
      pool: 'gemini',
      window: '5h',
      remainingPct: 92,
      resetTimeUtc: '2026-11-28T23:00:00.000Z'
    }
  ]
};

test('escapeCsvCell handles commas, double quotes, and newlines per RFC 4180', () => {
  assert.equal(escapeCsvCell('plain'), 'plain');
  assert.equal(escapeCsvCell('a,b'), '"a,b"');
  assert.equal(escapeCsvCell('say "hi"'), '"say ""hi"""');
  assert.equal(escapeCsvCell('line1\nline2'), '"line1\nline2"');
});

test('formatCsvBundle generates 3 CSV files with titles included by default and optional redaction', () => {
  const files = formatCsvBundle(SAMPLE_SNAPSHOT);
  assert.deepEqual(files.map((f) => f.filename), ['turns.csv', 'sessions.csv', 'quota_snapshots.csv']);
  assert.match(files[0].content, /^observed_at_utc,timestamp_source,conversation_id,/);
  assert.ok(files[1].content.includes('"Fix ""CSV"", quotes\nand newlines"'));

  const redacted = formatCsvBundle(SAMPLE_SNAPSHOT, { includeTitles: false });
  assert.ok(!redacted[1].content.includes('Fix ""CSV""'));
});

test('formatJsonBundle and writeExportBundle write 3 valid JSON files atomically', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-export-test-'));
  try {
    const files = formatJsonBundle(SAMPLE_SNAPSHOT);
    assert.deepEqual(files.map((f) => f.filename), ['turns.json', 'sessions.json', 'quota_snapshots.json']);

    const written = writeExportBundle(dir, files);
    assert.equal(written.length, 3);
    for (const w of written) {
      assert.ok(fs.existsSync(w.filePath));
      assert.ok(!fs.existsSync(`${w.filePath}.tmp`));
      const parsed = JSON.parse(fs.readFileSync(w.filePath, 'utf8'));
      assert.equal(parsed.schemaVersion, 1);
      assert.equal(parsed.count, 1);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('filterSnapshot filters by dateRange presets (today, 24h, 7d, 30d, all)', () => {
  const now = new Date('2026-11-28T18:00:00.000Z');
  const multiSnapshot = {
    collectedAtUtc: now.toISOString(),
    sessions: [
      { conversationId: 'c-today', parentConversationId: '', nestingDepth: 0, lastModifiedUtc: '2026-11-28T15:00:00.000Z' },
      { conversationId: 'c-20h', parentConversationId: '', nestingDepth: 0, lastModifiedUtc: '2026-11-27T22:00:00.000Z' },
      { conversationId: 'c-5d', parentConversationId: '', nestingDepth: 0, lastModifiedUtc: '2026-11-23T12:00:00.000Z' },
      { conversationId: 'c-20d', parentConversationId: '', nestingDepth: 0, lastModifiedUtc: '2026-11-08T12:00:00.000Z' },
      { conversationId: 'c-60d', parentConversationId: '', nestingDepth: 0, lastModifiedUtc: '2026-09-29T12:00:00.000Z' }
    ],
    turns: [
      { conversationId: 'c-today', turnIdx: 0, observedAtUtc: '2026-11-28T15:00:00.000Z' },
      { conversationId: 'c-20h', turnIdx: 0, observedAtUtc: '2026-11-27T22:00:00.000Z' },
      { conversationId: 'c-5d', turnIdx: 0, observedAtUtc: '2026-11-23T12:00:00.000Z' },
      { conversationId: 'c-20d', turnIdx: 0, observedAtUtc: '2026-11-08T12:00:00.000Z' },
      { conversationId: 'c-60d', turnIdx: 0, observedAtUtc: '2026-09-29T12:00:00.000Z' }
    ],
    quotaSnapshots: [
      { capturedAtUtc: '2026-11-28T15:00:00.000Z', pool: 'gemini', window: '5h', remainingPct: 90, resetTimeUtc: '' },
      { capturedAtUtc: '2026-11-23T12:00:00.000Z', pool: 'gemini', window: '5h', remainingPct: 80, resetTimeUtc: '' },
      { capturedAtUtc: '2026-09-29T12:00:00.000Z', pool: 'gemini', window: '5h', remainingPct: 70, resetTimeUtc: '' }
    ]
  };

  assert.equal(filterSnapshot(multiSnapshot, { dateRange: '24h', now }).sessions.length, 2);
  assert.equal(filterSnapshot(multiSnapshot, { dateRange: '7d', now }).sessions.length, 3);
  assert.equal(filterSnapshot(multiSnapshot, { dateRange: '30d', now }).sessions.length, 4);
  assert.equal(filterSnapshot(multiSnapshot, { dateRange: 'all', now }).sessions.length, 5);
  assert.equal(filterSnapshot(multiSnapshot, { dateRange: '7d', now }).quotaSnapshots.length, 2);
});

test('filterSnapshot exports a single conversation with all recursively spawned subagents', () => {
  const treeSnapshot = {
    collectedAtUtc: '2026-11-28T20:00:00.000Z',
    sessions: [
      { conversationId: 'root-1', parentConversationId: '', nestingDepth: 0, title: 'Main Chat', lastModifiedUtc: '2026-11-28T19:30:00.000Z' },
      { conversationId: 'sub-1', parentConversationId: 'root-1', nestingDepth: 1, title: '', lastModifiedUtc: '2026-11-28T19:15:00.000Z' },
      { conversationId: 'sub-1-nested', parentConversationId: 'sub-1', nestingDepth: 2, title: '', lastModifiedUtc: '2026-11-28T19:10:00.000Z' },
      { conversationId: 'other-root', parentConversationId: '', nestingDepth: 0, title: 'Other Chat', lastModifiedUtc: '2026-11-20T10:00:00.000Z' }
    ],
    turns: [
      { conversationId: 'root-1', turnIdx: 0, observedAtUtc: '2026-11-28T19:00:00.000Z' },
      { conversationId: 'sub-1', turnIdx: 0, observedAtUtc: '2026-11-28T19:15:00.000Z' },
      { conversationId: 'sub-1-nested', turnIdx: 0, observedAtUtc: '2026-11-28T19:10:00.000Z' },
      { conversationId: 'other-root', turnIdx: 0, observedAtUtc: '2026-11-20T10:00:00.000Z' }
    ],
    quotaSnapshots: [
      { capturedAtUtc: '2026-11-28T19:12:00.000Z', pool: 'gemini', window: '5h', remainingPct: 95, resetTimeUtc: '' },
      { capturedAtUtc: '2026-11-20T10:00:00.000Z', pool: 'gemini', window: '5h', remainingPct: 50, resetTimeUtc: '' }
    ]
  };

  const ids = collectConversationTreeIds(treeSnapshot.sessions, 'root-1');
  assert.deepEqual([...ids].sort(), ['root-1', 'sub-1', 'sub-1-nested']);

  const topLevel = getTopLevelConversations(treeSnapshot.sessions);
  assert.equal(topLevel.length, 2);
  assert.equal(topLevel[0].conversationId, 'root-1');
  assert.equal(topLevel[0].subagentCount, 2);

  const filtered = filterSnapshot(treeSnapshot, { conversationId: 'root-1' });
  assert.deepEqual(filtered.sessions.map((s) => s.conversationId), ['root-1', 'sub-1', 'sub-1-nested']);
  assert.equal(filtered.turns.length, 3);
  assert.equal(filtered.quotaSnapshots.length, 1);
  assert.equal(filtered.quotaSnapshots[0].remainingPct, 95);
});
