const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { reconcileCompactions, collectLocalTelemetry } = require('../src/telemetry/sessionAnalyzer');
const { extractSessionActivity } = require('../src/telemetry/activityReader');

function encodeVarint(val) {
  let v = BigInt(val);
  const bytes = [];
  do {
    let b = Number(v & 0x7fn);
    v >>= 7n;
    if (v > 0n) b |= 0x80;
    bytes.push(b);
  } while (v > 0n);
  return Buffer.from(bytes);
}

function encodeVarintField(tag, val) {
  return Buffer.concat([encodeVarint((BigInt(tag) << 3n) | 0n), encodeVarint(val)]);
}

function encodeLengthField(tag, payload) {
  const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(payload, 'utf8');
  return Buffer.concat([encodeVarint((BigInt(tag) << 3n) | 2n), encodeVarint(buf.length), buf]);
}

function buildGenBlob({ model, fresh, cached, output, thinking, response, context, ceiling }) {
  const usage = Buffer.concat([
    encodeVarintField(2, fresh),
    encodeVarintField(5, cached),
    encodeVarintField(3, output),
    encodeVarintField(9, thinking),
    encodeVarintField(10, response)
  ]);
  const ctxInner = Buffer.concat([
    encodeVarintField(1, context),
    encodeVarintField(4, ceiling)
  ]);
  const t1 = Buffer.concat([
    encodeLengthField(19, model),
    encodeLengthField(4, usage),
    encodeLengthField(9, encodeLengthField(10, ctxInner))
  ]);
  return encodeLengthField(1, t1);
}

test('reconcileCompactions flags sustained drops and ignores transient V-dips', () => {
  const turns = [
    { contextTokens: 120000, isCompacted: false, compactedAmount: 0 },
    { contextTokens: 80000, isCompacted: false, compactedAmount: 0 },  // transient dip (rebounds next turn)
    { contextTokens: 125000, isCompacted: false, compactedAmount: 0 }, // >= 85% of 120k
    { contextTokens: 30000, isCompacted: false, compactedAmount: 0 },  // true compaction (-95k)
    { contextTokens: 35000, isCompacted: false, compactedAmount: 0 }
  ];

  const count = reconcileCompactions(turns);
  assert.equal(count, 1);
  assert.equal(turns[1].isCompacted, false);
  assert.equal(turns[3].isCompacted, true);
  assert.equal(turns[3].compactedAmount, 95000);
});

test('collectLocalTelemetry extracts per-turn model switches, tokens, and activity counts', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-analyzer-test-'));
  try {
    const rootDir = path.join(home, '.gemini', 'antigravity');
    const convDir = path.join(rootDir, 'conversations');
    fs.mkdirSync(convDir, { recursive: true });

    const summariesDb = new DatabaseSync(path.join(rootDir, 'conversation_summaries.db'));
    summariesDb.exec(`
      CREATE TABLE conversation_summaries (
        conversation_id TEXT PRIMARY KEY, title TEXT, preview TEXT, step_count INTEGER,
        last_modified_time TEXT, workspace_uris TEXT, parent_conversation_id TEXT,
        nesting_depth INTEGER, agent_name TEXT, killed INTEGER, status TEXT,
        not_fully_idle INTEGER, raw_summary BLOB
      );
    `);
    summariesDb.prepare(`
      INSERT INTO conversation_summaries
      (conversation_id, title, step_count, last_modified_time, workspace_uris, nesting_depth, killed)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      'conv-1', 'Optimize BigQuery exporter', 4, '2026-11-28T18:10:00.000Z',
      '["file:///home/james/Documents/exporter"]', 0, 0
    );
    summariesDb.close();

    const convDb = new DatabaseSync(path.join(convDir, 'conv-1.db'));
    convDb.exec('CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);');
    convDb.exec('CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, step_payload BLOB);');

    const insMeta = convDb.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)');
    insMeta.run(0, buildGenBlob({
      model: 'gemini-3.1-pro', fresh: 2000, cached: 18000, output: 500, thinking: 300,
      response: 200, context: 20000, ceiling: 128000
    }));
    insMeta.run(1, buildGenBlob({
      model: 'gemini-3.8-flash', fresh: 1000, cached: 25000, output: 400, thinking: 100,
      response: 300, context: 26000, ceiling: 256000
    }));

    const insStep = convDb.prepare('INSERT INTO steps (idx, step_type, step_payload) VALUES (?, ?, ?)');
    insStep.run(0, 14, Buffer.from('user prompt'));
    insStep.run(1, 15, Buffer.from('planner response'));
    insStep.run(2, 132, Buffer.from('{"tool":"run_command","cmd":"npm test"}'));
    insStep.run(3, 132, Buffer.from('{"tool":"read_file","Path":"/home/james/a.js"}'));
    convDb.close();

    const cache = new Map();
    const res = collectLocalTelemetry({ homeDir: home, cache });

    assert.equal(res.sessions.length, 1);
    assert.equal(res.turns.length, 2);
    assert.equal(res.turns[0].modelName, 'gemini-3.1-pro');
    assert.equal(res.turns[1].modelName, 'gemini-3.8-flash');
    assert.equal(res.sessions[0].workspace, 'exporter');
    assert.equal(res.sessions[0].totalNonCachedInput, 3000);
    assert.equal(res.sessions[0].totalCachedInput, 43000);
    assert.equal(res.sessions[0].executedCommands, 1);
    assert.equal(res.sessions[0].filesReadCount, 1);
    assert.equal(cache.size, 1);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('extractSessionActivity handles step_type 15/132 without double-counting and deduplicates analyzedImages', () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-activity-test-'));
  try {
    const convId = 'conv-act-1';
    const dbPath = path.join(rootDir, `${convId}.db`);
    const uploadDir = path.join(rootDir, 'brain', convId, '.user_uploaded');
    fs.mkdirSync(uploadDir, { recursive: true });
    fs.writeFileSync(path.join(uploadDir, '.DS_Store'), '');
    fs.writeFileSync(path.join(uploadDir, 'img1.png'), 'png');
    fs.writeFileSync(path.join(uploadDir, 'img2.png'), 'png');

    const db = new DatabaseSync(dbPath);
    db.exec('CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, step_payload BLOB);');
    const ins = db.prepare('INSERT INTO steps (idx, step_type, step_payload) VALUES (?, ?, ?)');
    // Command present in BOTH step_type 15 (planner) and 132 (tool call) -> count 1, not 2
    ins.run(0, 15, Buffer.from('{"tool":"run_command","cmd":"ls"}'));
    ins.run(1, 132, Buffer.from('{"tool":"run_command","cmd":"ls"}'));
    // Subagent only in step_type 15 -> count 1
    ins.run(2, 15, Buffer.from('{"tool":"invoke_subagent"}'));
    // Web request only in step_type 132 -> count 1
    ins.run(3, 132, Buffer.from('{"tool":"search_web"}'));
    // 1 image step in payload, 2 non-dotfile uploads in .user_uploaded -> max(1, 2) = 2 (not 3 or 4)
    ins.run(4, 14, Buffer.from('attached image/png'));
    db.close();

    const act = extractSessionActivity(dbPath, { rootDir, conversationId: convId });
    assert.equal(act.executedCommands, 1);
    assert.equal(act.subagentsInvoked, 1);
    assert.equal(act.webRequests, 1);
    assert.equal(act.analyzedImages, 2);
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test('collectLocalTelemetry handles invalid last_modified_time without throwing', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-bad-date-test-'));
  try {
    const rootDir = path.join(home, '.gemini', 'antigravity');
    const convDir = path.join(rootDir, 'conversations');
    fs.mkdirSync(convDir, { recursive: true });

    const summariesDb = new DatabaseSync(path.join(rootDir, 'conversation_summaries.db'));
    summariesDb.exec(`
      CREATE TABLE conversation_summaries (
        conversation_id TEXT PRIMARY KEY, title TEXT, preview TEXT, step_count INTEGER,
        last_modified_time TEXT, workspace_uris TEXT, parent_conversation_id TEXT,
        nesting_depth INTEGER, agent_name TEXT, killed INTEGER, raw_summary BLOB
      );
    `);
    summariesDb.prepare(`
      INSERT INTO conversation_summaries (conversation_id, title, last_modified_time)
      VALUES (?, ?, ?)
    `).run('conv-bad-date', 'Bad Date Chat', 'not-a-valid-date');
    summariesDb.close();

    const convDb = new DatabaseSync(path.join(convDir, 'conv-bad-date.db'));
    convDb.exec('CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);');
    convDb.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(
      0,
      buildGenBlob({
        model: 'gemini-4-neon', fresh: 100, cached: 0, output: 50, thinking: 10,
        response: 40, context: 100, ceiling: 256000
      })
    );
    convDb.close();

    const res = collectLocalTelemetry({ homeDir: home });
    assert.equal(res.sessions.length, 1);
    assert.ok(!Number.isNaN(Date.parse(res.sessions[0].lastModifiedUtc)));
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('collectLocalTelemetry performs incremental updates and prunes deleted conversations', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-inc-test-'));
  try {
    const rootDir = path.join(home, '.gemini', 'antigravity');
    const convDir = path.join(rootDir, 'conversations');
    fs.mkdirSync(convDir, { recursive: true });

    const dbPath = path.join(convDir, 'conv-inc.db');
    const db = new DatabaseSync(dbPath);
    db.exec('CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);');
    db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(
      0,
      buildGenBlob({
        model: 'gemini-4-hydrogen', fresh: 1000, cached: 0, output: 100, thinking: 40,
        response: 60, context: 1000, ceiling: 512000
      })
    );
    db.close();

    const cache = new Map();
    const first = collectLocalTelemetry({ homeDir: home, cache });
    assert.equal(first.turns.length, 1);
    assert.equal(first.sessions[0].calls, 1);
    assert.equal(cache.size, 1);

    const db2 = new DatabaseSync(dbPath);
    db2.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(
      1,
      buildGenBlob({
        model: 'gemini-4-hydrogen', fresh: 500, cached: 900, output: 200, thinking: 50,
        response: 150, context: 1600, ceiling: 512000
      })
    );
    db2.close();

    const second = collectLocalTelemetry({ homeDir: home, cache });
    assert.equal(second.turns.length, 2);
    assert.equal(second.sessions[0].calls, 2);
    assert.equal(second.sessions[0].totalNonCachedInput, 1500);
    assert.equal(second.sessions[0].totalCachedInput, 900);

    fs.unlinkSync(dbPath);
    const third = collectLocalTelemetry({ homeDir: home, cache });
    assert.equal(third.sessions.length, 0);
    assert.equal(cache.size, 0);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('extractSessionActivity isolates read vs write paths within the same step and skips URLs', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-mixed-act-'));
  try {
    const dbPath = path.join(dir, 'mixed.db');
    const db = new DatabaseSync(dbPath);
    db.exec('CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, step_payload BLOB);');
    const mixedPayload = JSON.stringify([
      { tool: 'read_file', Path: '/repo/src/a.js' },
      { tool: 'edit_file', TargetFile: '/repo/src/b.js' },
      { tool: 'read_file', Path: 'https://example.com/docs' }
    ]);
    db.prepare('INSERT INTO steps (idx, step_type, step_payload) VALUES (?, ?, ?)').run(
      0,
      15,
      Buffer.from(mixedPayload)
    );
    db.close();

    const act = extractSessionActivity(dbPath);
    assert.equal(act.filesReadCount, 1);
    assert.equal(act.filesModifiedCount, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('collectLocalTelemetry supports minMtimeMs and conversationIds partial scans without losing cache', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-partial-'));
  try {
    const convDir = path.join(home, '.gemini', 'antigravity', 'conversations');
    fs.mkdirSync(convDir, { recursive: true });

    const oldDbPath = path.join(convDir, 'old-conv.db');
    const newDbPath = path.join(convDir, 'new-conv.db');
    for (const [cid, p] of [['old-conv', oldDbPath], ['new-conv', newDbPath]]) {
      const db = new DatabaseSync(p);
      db.exec('CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);');
      db.exec('CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, step_payload BLOB);');
      const genBlob = buildGenBlob({
        model: 'gemini-2.5-pro',
        fresh: 100,
        cached: 20,
        output: 10,
        thinking: 5,
        response: 15,
        context: 120,
        ceiling: 256000
      });
      db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(0, genBlob);
      db.close();
      assert.ok(cid);
    }

    const oldTime = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    fs.utimesSync(oldDbPath, oldTime, oldTime);

    const cache = new Map();
    const recentOnly = collectLocalTelemetry({
      homeDir: home,
      dataSource: 'ide',
      cache,
      minMtimeMs: Date.now() - 60 * 60 * 1000
    });
    assert.deepEqual(recentOnly.sessions.map((s) => s.conversationId), ['new-conv']);

    const full = collectLocalTelemetry({ homeDir: home, dataSource: 'ide', cache });
    assert.equal(full.sessions.length, 2);

    const targeted = collectLocalTelemetry({
      homeDir: home,
      dataSource: 'ide',
      cache,
      conversationIds: ['new-conv']
    });
    assert.equal(targeted.sessions.length, 2);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('extractSessionActivity supports incremental steps updates and row-deletion resets', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-inc-act-'));
  try {
    const dbPath = path.join(dir, 'inc.db');
    const db = new DatabaseSync(dbPath);
    db.exec('CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, step_payload BLOB);');
    db.prepare('INSERT INTO steps (idx, step_type, step_payload) VALUES (?, ?, ?)').run(
      0,
      14,
      Buffer.from('{"prompt":"hi"}')
    );
    db.prepare('INSERT INTO steps (idx, step_type, step_payload) VALUES (?, ?, ?)').run(
      1,
      15,
      Buffer.from(JSON.stringify([{ tool: 'read_file', Path: '/repo/a.js' }]))
    );
    db.close();

    const first = extractSessionActivity(dbPath, { returnState: true });
    assert.equal(first.activity.userPrompts, 1);
    assert.equal(first.activity.filesReadCount, 1);
    assert.equal(first.activity.executedCommands, 0);

    // No-op incremental check
    const same = extractSessionActivity(dbPath, { priorState: first.state, returnState: true });
    assert.deepEqual(same.activity, first.activity);

    // Append new step
    const db2 = new DatabaseSync(dbPath);
    db2.prepare('INSERT INTO steps (idx, step_type, step_payload) VALUES (?, ?, ?)').run(
      2,
      132,
      Buffer.from(JSON.stringify([{ tool: 'run_command' }, { tool: 'edit_file', TargetFile: '/repo/b.js' }]))
    );
    db2.close();

    const second = extractSessionActivity(dbPath, { priorState: same.state, returnState: true });
    assert.equal(second.activity.userPrompts, 1);
    assert.equal(second.activity.executedCommands, 1);
    assert.equal(second.activity.filesReadCount, 1);
    assert.equal(second.activity.filesModifiedCount, 1);

    // Delete a step -> must fall back and recount accurately
    const db3 = new DatabaseSync(dbPath);
    db3.exec('DELETE FROM steps WHERE idx = 2;');
    db3.close();

    const afterDelete = extractSessionActivity(dbPath, { priorState: second.state, returnState: true });
    assert.equal(afterDelete.activity.executedCommands, 0);
    assert.equal(afterDelete.activity.filesModifiedCount, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
