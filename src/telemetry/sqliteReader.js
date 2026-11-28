const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

/**
 * Read-only SQLite access layer for Antigravity local databases.
 *
 * Uses Node's built-in `node:sqlite` (DatabaseSync, readOnly: true) when available,
 * falling back to the `sqlite3` CLI via safe `execFileSync` (no shell interpolation).
 *
 * Adapted from antigravity-cockpit (MIT) and Antigravity-Telemetry (MIT).
 */

let nodeSqliteModule = undefined;
let customSqlitePath = null;
let cachedSqliteBin = undefined;
const cliModeByBin = new Map();

function getNodeSqlite() {
  if (nodeSqliteModule !== undefined) return nodeSqliteModule;
  try {
    nodeSqliteModule = require('node:sqlite');
  } catch {
    nodeSqliteModule = null;
  }
  return nodeSqliteModule;
}

function setCustomSqlitePath(customPath) {
  const trimmed = typeof customPath === 'string' ? customPath.trim() : '';
  const next = trimmed || null;
  if (customSqlitePath !== next) {
    customSqlitePath = next;
    cachedSqliteBin = undefined;
  }
}

function getSqliteBinary() {
  if (cachedSqliteBin !== undefined) return cachedSqliteBin;
  const candidates = [];
  if (customSqlitePath) candidates.push(customSqlitePath);
  candidates.push('sqlite3', 'sqlite3.exe');

  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || '';
    const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
    const systemRoot = process.env.SystemRoot || 'C:\\Windows';
    const userProfile = process.env.USERPROFILE || '';
    if (localAppData) {
      candidates.push(
        path.join(localAppData, 'Programs', 'sqlite3', 'sqlite3.exe'),
        path.join(localAppData, 'Microsoft', 'WindowsApps', 'sqlite3.exe')
      );
    }
    if (userProfile) {
      candidates.push(path.join(userProfile, 'scoop', 'shims', 'sqlite3.exe'));
    }
    candidates.push(
      'C:\\ProgramData\\chocolatey\\bin\\sqlite3.exe',
      path.join(programFiles, 'sqlite', 'sqlite3.exe'),
      path.join(systemRoot, 'System32', 'sqlite3.exe')
    );
  } else {
    candidates.push('/usr/bin/sqlite3', '/usr/local/bin/sqlite3', '/opt/homebrew/bin/sqlite3');
  }

  for (const bin of candidates) {
    try {
      execFileSync(bin, ['--version'], { stdio: 'ignore', timeout: 2000 });
      cachedSqliteBin = bin;
      return bin;
    } catch {
      // try next candidate
    }
  }
  cachedSqliteBin = null;
  return null;
}

const CLI_COL_SEP = '---AGCOL---';

/**
 * Parses `-header -separator` CLI output into an array of row objects.
 *
 * @param {string} stdout
 * @param {string} [sep]
 * @returns {Array<Record<string, string>>}
 */
function parseDelimitedCliOutput(stdout, sep = CLI_COL_SEP) {
  const lines = String(stdout || '')
    .split(/\r?\n/)
    .filter((line) => line.length > 0);
  if (lines.length < 2) return [];

  const headers = lines[0].split(sep);
  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    const parts = lines[i].split(sep);
    const row = {};
    for (let j = 0; j < headers.length; j++) {
      row[headers[j]] = parts[j] !== undefined ? parts[j] : '';
    }
    rows.push(row);
  }
  return rows;
}

/**
 * Executes a read-only SQL query via the `sqlite3` CLI with fallbacks for older
 * binaries that lack `-readonly` or `-json`.
 *
 * @param {string} bin
 * @param {string} dbPath
 * @param {string} renderedSql
 * @returns {Array<Record<string, any>>}
 */
function queryRowsViaCli(bin, dbPath, renderedSql) {
  const execOpts = {
    maxBuffer: 64 * 1024 * 1024,
    encoding: 'utf8',
    timeout: 5000,
    stdio: ['pipe', 'pipe', 'pipe']
  };

  const mode = cliModeByBin.get(bin);

  if (!mode || mode === 'readonly-json') {
    try {
      const stdout = execFileSync(bin, ['-readonly', '-json', dbPath, renderedSql], execOpts);
      cliModeByBin.set(bin, 'readonly-json');
      const trimmed = stdout.trim();
      return trimmed ? JSON.parse(trimmed) : [];
    } catch (err) {
      if (mode === 'readonly-json') throw err;
      const stderr = String((err && err.stderr) || '');
      if (!/unknown option/i.test(stderr)) {
        throw err;
      }
    }
  }

  if (!mode || mode === 'json') {
    try {
      const stdout = execFileSync(bin, ['-json', dbPath, renderedSql], execOpts);
      cliModeByBin.set(bin, 'json');
      const trimmed = stdout.trim();
      return trimmed ? JSON.parse(trimmed) : [];
    } catch (err) {
      if (mode === 'json') throw err;
      const stderr = String((err && err.stderr) || '');
      if (!/unknown option/i.test(stderr)) {
        throw err;
      }
    }
  }

  // 3. Legacy sqlite3 (no -json): -header -separator
  const stdout = execFileSync(
    bin,
    ['-header', '-separator', CLI_COL_SEP, dbPath, renderedSql],
    execOpts
  );
  cliModeByBin.set(bin, 'delimited');
  return parseDelimitedCliOutput(stdout, CLI_COL_SEP);
}

/**
 * Executes a read-only SQL query and returns an array of row objects.
 *
 * @param {string} dbPath
 * @param {string} sql
 * @param {Array<string | number>} [params]
 * @returns {Array<Record<string, any>>}
 */
function queryRows(dbPath, sql, params = []) {
  const sqlite = getNodeSqlite();
  if (sqlite && sqlite.DatabaseSync) {
    const db = new sqlite.DatabaseSync(dbPath, { readOnly: true });
    try {
      const stmt = db.prepare(sql);
      return params.length > 0 ? stmt.all(...params) : stmt.all();
    } finally {
      db.close();
    }
  }

  const bin = getSqliteBinary();
  if (!bin) {
    throw new Error('Neither node:sqlite nor sqlite3 CLI is available.');
  }

  // Inline validated numeric parameters only for CLI fallback (all internal queries use numeric params)
  let renderedSql = sql;
  for (const p of params) {
    if (typeof p !== 'number' || !Number.isFinite(p)) {
      throw new Error('CLI sqlite fallback only supports numeric parameters.');
    }
    renderedSql = renderedSql.replace('?', String(p));
  }

  return queryRowsViaCli(bin, dbPath, renderedSql);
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

  const fullQuery = `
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
  const minimalQuery = `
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
      hex(raw_summary) AS raw_summary_hex
    FROM conversation_summaries
  `;

  try {
    const rows = queryRows(summariesDbPath, fullQuery);
    return { status: rows.length > 0 ? 'ok' : 'empty', rows };
  } catch {
    try {
      const rows = queryRows(summariesDbPath, minimalQuery);
      return { status: rows.length > 0 ? 'ok' : 'empty', rows };
    } catch {
      return { status: 'locked', rows: [] };
    }
  }
}

/**
 * Reads `gen_metadata` rows from a conversation DB, optionally incrementally (`idx > afterIdx`).
 *
 * @param {string} dbPath
 * @param {number} [afterIdx]
 * @returns {{ totalRows: number, maxIdx: number, rows: Array<{ idx: number, data: Buffer }> } | null}
 */
function readGenMetadataRows(dbPath, afterIdx = -1) {
  if (!dbPath || !fs.existsSync(dbPath)) return null;
  try {
    const sqlite = getNodeSqlite();
    if (sqlite && sqlite.DatabaseSync) {
      const db = new sqlite.DatabaseSync(dbPath, { readOnly: true });
      try {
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
      } finally {
        db.close();
      }
    }

    let totalRows = 0;
    let maxIdx = -1;
    if (afterIdx >= 0) {
      const stats = queryRows(
        dbPath,
        'SELECT COUNT(*) AS cnt, COALESCE(MAX(idx), -1) AS maxIdx FROM gen_metadata'
      );
      totalRows = Number((stats[0] && stats[0].cnt) || 0);
      maxIdx = Number(stats[0] && stats[0].maxIdx !== undefined ? stats[0].maxIdx : -1);
    }

    const rawRows = afterIdx >= 0
      ? queryRows(dbPath, 'SELECT idx, hex(data) AS data_hex FROM gen_metadata WHERE idx > ? ORDER BY idx ASC', [afterIdx])
      : queryRows(dbPath, 'SELECT idx, hex(data) AS data_hex FROM gen_metadata ORDER BY idx ASC');

    const rows = rawRows
      .map((r) => {
        const buf = typeof r.data_hex === 'string' && r.data_hex.length > 0
          ? Buffer.from(r.data_hex, 'hex')
          : null;
        return { idx: Number(r.idx), data: buf };
      })
      .filter((r) => Number.isFinite(r.idx) && r.data !== null);

    if (afterIdx < 0) {
      totalRows = rows.length;
      maxIdx = rows.length > 0 ? rows[rows.length - 1].idx : -1;
    }

    return { totalRows, maxIdx, rows };
  } catch {
    return null;
  }
}

/**
 * Reads `trajectory_metadata_blob` (`id = 'main'`) as a fallback for live uncataloged workspaces.
 *
 * @param {string} dbPath
 * @returns {Buffer | null}
 */
function readInDbWorkspaceBlob(dbPath) {
  if (!dbPath || !fs.existsSync(dbPath)) return null;
  try {
    const rows = queryRows(dbPath, "SELECT hex(data) AS data_hex FROM trajectory_metadata_blob WHERE id = 'main' LIMIT 1");
    if (!rows[0]) return null;
    if (typeof rows[0].data_hex === 'string' && rows[0].data_hex.length > 0) {
      return Buffer.from(rows[0].data_hex, 'hex');
    }
    return null;
  } catch {
    return null;
  }
}

module.exports = {
  setCustomSqlitePath,
  getSqliteBinary,
  parseDelimitedCliOutput,
  queryRowsViaCli,
  queryRows,
  getWalSignature,
  readConversationSummaries,
  readGenMetadataRows,
  readInDbWorkspaceBlob
};
