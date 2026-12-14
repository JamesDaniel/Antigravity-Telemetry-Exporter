const fs = require('fs');
const path = require('path');
const { openReadOnlyDb, queryRows } = require('./sqliteReader');

const FILE_PATH_RE = /"(?:AbsolutePath|TargetFile|filePath|file_path|target_file|Path|path|File|file)":\s*"([^"]+)"/g;
const WRITE_TOOLS = ['replace_file_content', 'write_to_file', 'edit_file', 'write_file'];
const READ_TOOLS = ['view_file', 'read_file'];

function lastToolPosition(text, toolNames) {
  let latest = -1;
  for (const name of toolNames) {
    const idx = text.lastIndexOf(name);
    if (idx > latest) latest = idx;
  }
  return latest;
}

function emptyCounts() {
  return {
    userPrompts: 0,
    assistantResponses: 0,
    totalToolCalls: 0,
    executedCommands15: 0,
    executedCommands132: 0,
    subagentsInvoked15: 0,
    subagentsInvoked132: 0,
    webRequests15: 0,
    webRequests132: 0,
    imageSteps: 0,
    lastUserPromptStepIdx: -1
  };
}

function emptyActivity() {
  return {
    userPrompts: 0,
    assistantResponses: 0,
    totalToolCalls: 0,
    executedCommands: 0,
    subagentsInvoked: 0,
    webRequests: 0,
    analyzedImages: 0,
    filesReadCount: 0,
    filesModifiedCount: 0
  };
}

function countsToActivity(counts, readSet, modSet) {
  return {
    userPrompts: counts.userPrompts,
    assistantResponses: counts.assistantResponses,
    totalToolCalls: counts.totalToolCalls,
    executedCommands: Math.max(counts.executedCommands15, counts.executedCommands132),
    subagentsInvoked: Math.max(counts.subagentsInvoked15, counts.subagentsInvoked132),
    webRequests: Math.max(counts.webRequests15, counts.webRequests132),
    analyzedImages: counts.imageSteps,
    filesReadCount: readSet.size,
    filesModifiedCount: modSet.size,
    lastUserPromptStepIdx: counts.lastUserPromptStepIdx >= 0 ? counts.lastUserPromptStepIdx : null
  };
}

function applyUploadImages(activity, options) {
  if (options.rootDir && options.conversationId) {
    const uploadDir = path.join(options.rootDir, 'brain', options.conversationId, '.user_uploaded');
    try {
      if (fs.existsSync(uploadDir)) {
        const uploadedImages = fs.readdirSync(uploadDir).filter((f) => !f.startsWith('.')).length;
        activity.analyzedImages = Math.max(activity.analyzedImages, uploadedImages);
      }
    } catch {
      // Ignore unreadable upload directories
    }
  }
  return activity;
}

/**
 * Extracts privacy-safe workload activity counts from a conversation's `steps` table
 * and optional `brain/<id>/.user_uploaded` directory.
 * Supports reusing an open `DatabaseSync` handle (`options.db`) and incremental reads (`options.priorState`).
 *
 * Adapted from Antigravity-Telemetry (MIT). Exports counts only (no raw prompts or file paths).
 *
 * @param {string} dbPath
 * @param {{ rootDir?: string, conversationId?: string, db?: any, priorState?: any, returnState?: boolean }} [options]
 */
function extractSessionActivity(dbPath, options = {}) {
  const existingDb = options.db || null;
  if (!existingDb && (!dbPath || !fs.existsSync(dbPath))) {
    const activity = emptyActivity();
    return options.returnState ? { activity, state: null } : activity;
  }

  let ownedDb = null;
  const db = existingDb || (ownedDb = openReadOnlyDb(dbPath));
  if (!db) {
    const activity = emptyActivity();
    return options.returnState ? { activity, state: null } : activity;
  }

  let state = null;
  let counts = emptyCounts();
  let readSet = new Set();
  let modSet = new Set();

  try {
    const prior = options.priorState;
    let useIncremental = Boolean(prior && typeof prior.maxIdx === 'number' && prior.maxIdx >= 0 && prior.counts);
    let totalRows = 0;
    let maxIdx = -1;

    if (useIncremental) {
      const stats = queryRows(
        dbPath,
        'SELECT COUNT(*) AS cnt, COALESCE(MAX(idx), -1) AS maxIdx FROM steps',
        [],
        db
      );
      totalRows = Number((stats[0] && stats[0].cnt) || 0);
      maxIdx = Number(stats[0] && stats[0].maxIdx !== undefined ? stats[0].maxIdx : -1);
      if (totalRows < prior.totalRows || maxIdx < prior.maxIdx) {
        useIncremental = false;
      }
    }

    if (useIncremental) {
      counts = { ...prior.counts };
      readSet = new Set(prior.readSet);
      modSet = new Set(prior.modSet);
    }

    if (!useIncremental || maxIdx > prior.maxIdx) {
      const afterIdx = useIncremental ? prior.maxIdx : -1;
      const whereClause = afterIdx >= 0 ? 'WHERE idx > ?' : '';
      const params = afterIdx >= 0 ? [afterIdx] : [];

      const countRows = queryRows(
        dbPath,
        `SELECT
          COUNT(*) AS rowCount,
          COALESCE(MAX(idx), -1) AS maxIdx,
          SUM(CASE WHEN step_type = 14 THEN 1 ELSE 0 END) AS userPrompts,
          SUM(CASE WHEN step_type = 15 THEN 1 ELSE 0 END) AS assistantResponses,
          SUM(CASE WHEN step_type = 132 THEN 1 ELSE 0 END) AS totalToolCalls,
          SUM(CASE WHEN step_type = 15 AND instr(CAST(step_payload AS TEXT), 'run_command') > 0 THEN 1 ELSE 0 END) AS executedCommands15,
          SUM(CASE WHEN step_type = 132 AND instr(CAST(step_payload AS TEXT), 'run_command') > 0 THEN 1 ELSE 0 END) AS executedCommands132,
          SUM(CASE WHEN step_type = 15 AND instr(CAST(step_payload AS TEXT), 'invoke_subagent') > 0 THEN 1 ELSE 0 END) AS subagentsInvoked15,
          SUM(CASE WHEN step_type = 132 AND instr(CAST(step_payload AS TEXT), 'invoke_subagent') > 0 THEN 1 ELSE 0 END) AS subagentsInvoked132,
          SUM(CASE WHEN step_type = 15 AND (
            instr(CAST(step_payload AS TEXT), 'read_url_content') > 0 OR
            instr(CAST(step_payload AS TEXT), 'search_web') > 0
          ) THEN 1 ELSE 0 END) AS webRequests15,
          SUM(CASE WHEN step_type = 132 AND (
            instr(CAST(step_payload AS TEXT), 'read_url_content') > 0 OR
            instr(CAST(step_payload AS TEXT), 'search_web') > 0
          ) THEN 1 ELSE 0 END) AS webRequests132,
          SUM(CASE WHEN instr(CAST(step_payload AS TEXT), 'image/') > 0 OR
            instr(CAST(step_payload AS TEXT), 'browser_screenshot') > 0 THEN 1 ELSE 0 END) AS imageSteps,
          COALESCE(MAX(CASE WHEN step_type = 14 THEN idx ELSE NULL END), -1) AS maxUserPromptIdx
        FROM steps ${whereClause}`,
        params,
        db
      );

      if (countRows[0]) {
        if (!useIncremental) {
          totalRows = Number(countRows[0].rowCount) || 0;
          maxIdx = countRows[0].maxIdx !== undefined ? Number(countRows[0].maxIdx) : -1;
        }
        counts.userPrompts += Number(countRows[0].userPrompts) || 0;
        counts.assistantResponses += Number(countRows[0].assistantResponses) || 0;
        counts.totalToolCalls += Number(countRows[0].totalToolCalls) || 0;
        counts.executedCommands15 += Number(countRows[0].executedCommands15) || 0;
        counts.executedCommands132 += Number(countRows[0].executedCommands132) || 0;
        counts.subagentsInvoked15 += Number(countRows[0].subagentsInvoked15) || 0;
        counts.subagentsInvoked132 += Number(countRows[0].subagentsInvoked132) || 0;
        counts.webRequests15 += Number(countRows[0].webRequests15) || 0;
        counts.webRequests132 += Number(countRows[0].webRequests132) || 0;
        counts.imageSteps += Number(countRows[0].imageSteps) || 0;
        const maxPromptIdx = countRows[0].maxUserPromptIdx !== undefined ? Number(countRows[0].maxUserPromptIdx) : -1;
        if (maxPromptIdx > counts.lastUserPromptStepIdx) {
          counts.lastUserPromptStepIdx = maxPromptIdx;
        }
      }

      const fileWhere = afterIdx >= 0 ? 'idx > ? AND ' : '';
      const fileRows = queryRows(
        dbPath,
        `SELECT CAST(step_payload AS TEXT) AS payload
         FROM steps
         WHERE ${fileWhere}(step_type = 15 OR step_type = 132) AND (
           instr(CAST(step_payload AS TEXT), 'view_file') > 0 OR
           instr(CAST(step_payload AS TEXT), 'read_file') > 0 OR
           instr(CAST(step_payload AS TEXT), 'replace_file_content') > 0 OR
           instr(CAST(step_payload AS TEXT), 'write_to_file') > 0 OR
           instr(CAST(step_payload AS TEXT), 'edit_file') > 0 OR
           instr(CAST(step_payload AS TEXT), 'write_file') > 0
         )`,
        params,
        db
      );

      for (const row of fileRows) {
        const payload = typeof row.payload === 'string' ? row.payload : '';
        if (!payload) continue;
        const isWrite = /replace_file_content|write_to_file|edit_file|write_file/.test(payload);
        const isRead = /view_file|read_file/.test(payload);
        FILE_PATH_RE.lastIndex = 0;
        let match;
        while ((match = FILE_PATH_RE.exec(payload)) !== null) {
          const raw = match[1].replace(/\\\\/g, '\\');
          if (!raw || raw.startsWith('http://') || raw.startsWith('https://')) continue;
          const normalized = path.normalize(raw);
          if (isRead && isWrite) {
            const prefix = payload.slice(0, match.index);
            const lastRead = lastToolPosition(prefix, READ_TOOLS);
            const lastWrite = lastToolPosition(prefix, WRITE_TOOLS);
            if (lastWrite > lastRead) modSet.add(normalized);
            else if (lastRead >= 0) readSet.add(normalized);
          } else {
            if (isWrite) modSet.add(normalized);
            if (isRead) readSet.add(normalized);
          }
        }
      }
    }

    state = { totalRows, maxIdx, counts, readSet, modSet };
  } catch {
    // Steps table may not exist yet in brand-new DBs; return partial counts safely.
  } finally {
    if (ownedDb) {
      try {
        ownedDb.close();
      } catch {
        // Ignore close errors
      }
    }
  }

  const activity = applyUploadImages(countsToActivity(counts, readSet, modSet), options);
  return options.returnState ? { activity, state } : activity;
}

module.exports = {
  emptyActivity,
  extractSessionActivity
};
