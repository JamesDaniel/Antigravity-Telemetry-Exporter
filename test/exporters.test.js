const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { escapeCsvCell, formatCsvBundle } = require('../src/exporters/csvExporter');
const { formatJsonBundle } = require('../src/exporters/jsonExporter');
const { writeExportBundle } = require('../src/exporters/fileSink');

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
