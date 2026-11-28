const fs = require('fs');
const path = require('path');
const { queryRows } = require('./sqliteReader');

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

/**
 * Extracts privacy-safe workload activity counts from a conversation's `steps` table
 * and optional `brain/<id>/.user_uploaded` directory.
 *
 * Adapted from Antigravity-Telemetry (MIT). Exports counts only (no raw prompts or file paths).
 *
 * @param {string} dbPath
 * @param {{ rootDir?: string, conversationId?: string }} [options]
 */
function extractSessionActivity(dbPath, options = {}) {
  const activity = emptyActivity();
  if (!dbPath || !fs.existsSync(dbPath)) return activity;

  try {
    const counts = queryRows(
      dbPath,
      `SELECT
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
          instr(CAST(step_payload AS TEXT), 'browser_screenshot') > 0 THEN 1 ELSE 0 END) AS imageSteps
      FROM steps`
    );

    if (counts[0]) {
      activity.userPrompts = Number(counts[0].userPrompts) || 0;
      activity.assistantResponses = Number(counts[0].assistantResponses) || 0;
      activity.totalToolCalls = Number(counts[0].totalToolCalls) || 0;
      activity.executedCommands = Math.max(
        Number(counts[0].executedCommands15) || 0,
        Number(counts[0].executedCommands132) || 0
      );
      activity.subagentsInvoked = Math.max(
        Number(counts[0].subagentsInvoked15) || 0,
        Number(counts[0].subagentsInvoked132) || 0
      );
      activity.webRequests = Math.max(
        Number(counts[0].webRequests15) || 0,
        Number(counts[0].webRequests132) || 0
      );
      activity.analyzedImages = Number(counts[0].imageSteps) || 0;
    }

    const fileRows = queryRows(
      dbPath,
      `SELECT CAST(step_payload AS TEXT) AS payload
       FROM steps
       WHERE (step_type = 15 OR step_type = 132) AND (
         instr(CAST(step_payload AS TEXT), 'view_file') > 0 OR
         instr(CAST(step_payload AS TEXT), 'read_file') > 0 OR
         instr(CAST(step_payload AS TEXT), 'replace_file_content') > 0 OR
         instr(CAST(step_payload AS TEXT), 'write_to_file') > 0 OR
         instr(CAST(step_payload AS TEXT), 'edit_file') > 0 OR
         instr(CAST(step_payload AS TEXT), 'write_file') > 0
       )`
    );

    const readSet = new Set();
    const modSet = new Set();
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
    activity.filesReadCount = readSet.size;
    activity.filesModifiedCount = modSet.size;
  } catch {
    // Steps table may not exist yet in brand-new DBs; return partial counts safely.
  }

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

module.exports = {
  emptyActivity,
  extractSessionActivity
};
