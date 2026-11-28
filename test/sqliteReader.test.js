const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const {
  getSqliteBinary,
  parseDelimitedCliOutput,
  queryRowsViaCli,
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

test('parseDelimitedCliOutput and queryRowsViaCli handle hex BLOBs cleanly without raw binary columns', () => {
  const parsed = parseDelimitedCliOutput(
    'idx---AGCOL---data_hex\n0---AGCOL---0A0101\n1---AGCOL---0A0102\n'
  );
  assert.deepEqual(parsed, [
    { idx: '0', data_hex: '0A0101' },
    { idx: '1', data_hex: '0A0102' }
  ]);
  assert.deepEqual(parseDelimitedCliOutput(''), []);

  const bin = getSqliteBinary();
  if (!bin) return;

  const dir = makeTempDir();
  try {
    const dbPath = path.join(dir, 'cli-blob.db');
    const db = new DatabaseSync(dbPath);
    db.exec('CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);');
    // Binary bytes that are NOT valid UTF-8
    db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(0, Buffer.from([0xff, 0x00, 0xfe, 0x80]));
    db.close();

    const rows = queryRowsViaCli(bin, dbPath, 'SELECT idx, hex(data) AS data_hex FROM gen_metadata ORDER BY idx ASC');
    assert.equal(rows.length, 1);
    assert.equal(Number(rows[0].idx), 0);
    assert.equal(rows[0].data_hex, 'FF00FE80');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
