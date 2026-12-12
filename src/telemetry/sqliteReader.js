const fs = require('fs');

/**
 * Read-only SQLite access layer for Antigravity local databases using Node's built-in `node:sqlite`.
 *
 * Adapted from antigravity-cockpit (MIT) and Antigravity-Telemetry (MIT).
 */

let nodeSqliteModule = undefined;

function getNodeSqlite() {
  if (nodeSqliteModule === undefined) {
    try {
      nodeSqliteModule = require('node:sqlite');
    } catch {
      nodeSqliteModule = null;
    }
  }
  if (!nodeSqliteModule || !nodeSqliteModule.DatabaseSync) {
    throw new Error('Built-in node:sqlite is unavailable. Please update Antigravity / VS Code to version 1.101.0 or newer (Node.js 22.13+ SQLite support).');
  }
  return nodeSqliteModule;
}

/**
 * Opens a read-only `DatabaseSync` handle for `dbPath`, or returns `null` if missing/unopenable.
 * Still throws if `node:sqlite` itself is unavailable.
 *
 * @param {string} dbPath
 */
function openReadOnlyDb(dbPath) {
  if (!dbPath || !fs.existsSync(dbPath)) return null;
  const { DatabaseSync } = getNodeSqlite();
  try {
    return new DatabaseSync(dbPath, { readOnly: true });
  } catch {
    return null;
  }
}

/**
 * Executes a read-only SQL query and returns an array of row objects.
 *
 * @param {string} dbPath
 * @param {string} sql
 * @param {Array<string | number>} [params]
 * @param {any} [existingDb]
 * @returns {Array<Record<string, any>>}
 */
function queryRows(dbPath, sql, params = [], existingDb = null) {
  if (existingDb) {
    const stmt = existingDb.prepare(sql);
    return params.length > 0 ? stmt.all(...params) : stmt.all();
  }
  const { DatabaseSync } = getNodeSqlite();
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const stmt = db.prepare(sql);
    return params.length > 0 ? stmt.all(...params) : stmt.all();
  } finally {
    db.close();
  }
}

/**
 * Returns a WAL signature (`<mtimeMs>:<size>`) for cache invalidation when `-wal` changes.
 *
 * @param {string} dbPath
 * @returns {string}
 */
function getWalSignature(dbPath) {
  try {
    const stat = fs.statSync(`${dbPath}-wal`);
    return `${stat.mtimeMs}:${stat.size}`;
  } catch {
    return 'none';
  }
}

/**
 * Reads `conversation_summaries.db` with 3-state semantics:
 * - `{ status: 'ok', rows }`
 * - `{ status: 'empty', rows: [] }` (DB missing or empty)
 * - `{ status: 'locked', rows: [] }` (DB locked or unreadable)
 *
 * @param {string} summariesDbPath
 */
function readConversationSummaries(summariesDbPath) {
  if (!summariesDbPath || !fs.existsSync(summariesDbPath)) {
    return { status: 'empty', rows: [] };
  }
  getNodeSqlite();

  const query = `
    SELECT
      conversation_id,
      title,
      preview,
      step_count,
      last_modified_time,
      workspace_uris,
      parent_conversation_id,
      nesting_depth,
      agent_name,
      killed,
      status,
      not_fully_idle,
      hex(raw_summary) AS raw_summary_hex
    FROM conversation_summaries
  `;

  try {
    const rows = queryRows(summariesDbPath, query);
    return { status: rows.length > 0 ? 'ok' : 'empty', rows };
  } catch {
    return { status: 'locked', rows: [] };
  }
}

/**
 * Reads `gen_metadata` rows from a conversation DB, optionally incrementally (`idx > afterIdx`).
 *
 * @param {string} dbPath
 * @param {number} [afterIdx]
 * @param {any} [existingDb]
 * @returns {{ totalRows: number, maxIdx: number, rows: Array<{ idx: number, data: Buffer }> } | null}
 */
function readGenMetadataRows(dbPath, afterIdx = -1, existingDb = null) {
  if (!existingDb && (!dbPath || !fs.existsSync(dbPath))) return null;
  const { DatabaseSync } = getNodeSqlite();
  let db = existingDb;
  let ownsDb = false;
  try {
    if (!db) {
      db = new DatabaseSync(dbPath, { readOnly: true });
      ownsDb = true;
    }
    let totalRows = 0;
    let maxIdx = -1;
    if (afterIdx >= 0) {
      const stats = db.prepare('SELECT COUNT(*) AS cnt, COALESCE(MAX(idx), -1) AS maxIdx FROM gen_metadata').all();
      totalRows = Number((stats[0] && stats[0].cnt) || 0);
      maxIdx = Number(stats[0] && stats[0].maxIdx !== undefined ? stats[0].maxIdx : -1);
    }

    const rawRows = afterIdx >= 0
      ? db.prepare('SELECT idx, data FROM gen_metadata WHERE idx > ? ORDER BY idx ASC').all(afterIdx)
      : db.prepare('SELECT idx, data FROM gen_metadata ORDER BY idx ASC').all();

    const rows = [];
    for (const r of rawRows) {
      const idx = Number(r.idx);
      const buf = r.data && r.data.length > 0 ? Buffer.from(r.data) : null;
      if (Number.isFinite(idx) && buf !== null) {
        rows.push({ idx, data: buf });
      }
    }

    if (afterIdx < 0) {
      totalRows = rows.length;
      maxIdx = rows.length > 0 ? rows[rows.length - 1].idx : -1;
    }
    return { totalRows, maxIdx, rows };
  } catch {
    return null;
  } finally {
    if (ownsDb && db) {
      try {
        db.close();
      } catch {
        // Ignore close errors
      }
    }
  }
}

/**
 * Reads `trajectory_metadata_blob` (`id = 'main'`) as a fallback for live uncataloged workspaces.
 *
 * @param {string} dbPath
 * @param {any} [existingDb]
 * @returns {Buffer | null}
 */
function readInDbWorkspaceBlob(dbPath, existingDb = null) {
  if (!existingDb && (!dbPath || !fs.existsSync(dbPath))) return null;
  getNodeSqlite();
  try {
    const rows = queryRows(dbPath, "SELECT data FROM trajectory_metadata_blob WHERE id = 'main' LIMIT 1", [], existingDb);
    if (!rows[0] || !rows[0].data || rows[0].data.length === 0) return null;
    return Buffer.from(rows[0].data);
  } catch {
    return null;
  }
}

module.exports = {
  getNodeSqlite,
  openReadOnlyDb,
  queryRows,
  getWalSignature,
  readConversationSummaries,
  readGenMetadataRows,
  readInDbWorkspaceBlob
};
