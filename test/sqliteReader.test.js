const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const {
  getWalSignature,
  readConversationSummaries,
  readGenMetadataRows,
  readInDbWorkspaceBlob
} = require('../src/telemetry/sqliteReader');

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ag-sqlite-test-'));
}

test('readConversationSummaries reads rows and returns empty when missing', () => {
  const dir = makeTempDir();
  try {
    const missing = readConversationSummaries(path.join(dir, 'nope.db'));
    assert.deepEqual(missing, { status: 'empty', rows: [] });

    const dbPath = path.join(dir, 'conversation_summaries.db');
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE conversation_summaries (
        conversation_id TEXT PRIMARY KEY,
        title TEXT,
        preview TEXT,
        step_count INTEGER,
        last_modified_time TEXT,
        workspace_uris TEXT,
        parent_conversation_id TEXT,
        nesting_depth INTEGER,
        agent_name TEXT,
        killed INTEGER,
        status TEXT,
        not_fully_idle INTEGER,
        raw_summary BLOB
      );
    `);
    db.prepare(`
      INSERT INTO conversation_summaries
      (conversation_id, title, step_count, last_modified_time, workspace_uris, nesting_depth, killed, raw_summary)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      '11111111-1111-1111-1111-111111111111',
      'Billing analysis chat',
      12,
      '2026-11-28T18:00:00Z',
      '["file:///home/james/app"]',
      0,
      0,
      Buffer.from([0x01, 0x02])
    );
    db.close();

    const res = readConversationSummaries(dbPath);
    assert.equal(res.status, 'ok');
    assert.equal(res.rows.length, 1);
    assert.equal(res.rows[0].title, 'Billing analysis chat');
    assert.equal(res.rows[0].raw_summary_hex, '0102');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('readGenMetadataRows supports full and incremental reads plus WAL signature', () => {
  const dir = makeTempDir();
  try {
    const dbPath = path.join(dir, 'conv.db');
    const db = new DatabaseSync(dbPath);
    db.exec('CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);');
    db.exec('CREATE TABLE trajectory_metadata_blob (id TEXT PRIMARY KEY, data BLOB);');
    const ins = db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)');
    ins.run(0, Buffer.from([0x0a, 0x01, 0x01]));
    ins.run(1, Buffer.from([0x0a, 0x01, 0x02]));
    db.prepare('INSERT INTO trajectory_metadata_blob (id, data) VALUES (?, ?)').run('main', Buffer.from('ws-blob'));
    db.close();

    const full = readGenMetadataRows(dbPath);
    assert.equal(full.totalRows, 2);
    assert.equal(full.maxIdx, 1);
    assert.equal(full.rows.length, 2);
    assert.deepEqual(full.rows[0].data, Buffer.from([0x0a, 0x01, 0x01]));

    const inc = readGenMetadataRows(dbPath, 0);
    assert.equal(inc.totalRows, 2);
    assert.equal(inc.rows.length, 1);
    assert.equal(inc.rows[0].idx, 1);

    const wsBlob = readInDbWorkspaceBlob(dbPath);
    assert.equal(wsBlob.toString('utf8'), 'ws-blob');

    assert.equal(getWalSignature(dbPath), 'none');
    fs.writeFileSync(`${dbPath}-wal`, 'wal-bytes');
    assert.notEqual(getWalSignature(dbPath), 'none');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('getNodeSqlite throws consistently on repeated calls when node:sqlite is unavailable', () => {
  const Module = require('module');
  const origLoad = Module._load;
  const readerPath = require.resolve('../src/telemetry/sqliteReader');
  delete require.cache[readerPath];
  Module._load = function (request, ...rest) {
    if (request === 'node:sqlite') throw new Error('Cannot find module node:sqlite');
    return origLoad.call(this, request, ...rest);
  };
  try {
    const { getNodeSqlite } = require('../src/telemetry/sqliteReader');
    assert.throws(() => getNodeSqlite(), /node:sqlite is unavailable/);
    assert.throws(() => getNodeSqlite(), /node:sqlite is unavailable/);
  } finally {
    Module._load = origLoad;
    delete require.cache[readerPath];
  }
});
