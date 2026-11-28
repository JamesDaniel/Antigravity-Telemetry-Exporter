/**
 * Snapshot filtering utilities for date-range exports and single-conversation
 * (+ recursively spawned subagents) exports.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const CONVERSATION_QUOTA_BUFFER_MS = 5 * 60 * 1000;

const DATE_RANGE_PRESETS = [
  { value: 'today', label: 'Today', description: 'Since local midnight' },
  { value: '24h', label: 'Last 24 hours', description: 'Rolling 24-hour window' },
  { value: '7d', label: 'Last 7 days', description: 'Rolling 7-day window' },
  { value: '30d', label: 'Last 30 days', description: 'Rolling 30-day window' },
  { value: 'all', label: 'All time', description: 'Export full telemetry history' }
];

/**
 * Resolves inclusive `[startMs, endMs]` bounds from a preset or explicit ISO timestamps.
 *
 * @param {{ dateRange?: string, sinceUtc?: string, untilUtc?: string, now?: Date | number | string }} [options]
 * @returns {{ startMs: number | null, endMs: number | null }}
 */
function resolveDateBounds(options = {}) {
  const nowDate = options.now !== undefined ? new Date(options.now) : new Date();
  const nowMs = nowDate.getTime();

  let startMs = null;
  let endMs = null;

  if (options.sinceUtc) {
    const parsed = Date.parse(options.sinceUtc);
    if (Number.isFinite(parsed)) startMs = parsed;
  }
  if (options.untilUtc) {
    const parsed = Date.parse(options.untilUtc);
    if (Number.isFinite(parsed)) endMs = parsed;
  }

  if (startMs === null && endMs === null) {
    const range = String(options.dateRange || 'all').toLowerCase();
    if (range === 'today') {
      const midnight = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate());
      startMs = midnight.getTime();
      endMs = nowMs;
    } else if (range === '24h') {
      startMs = nowMs - DAY_MS;
      endMs = nowMs;
    } else if (range === '7d') {
      startMs = nowMs - 7 * DAY_MS;
      endMs = nowMs;
    } else if (range === '30d') {
      startMs = nowMs - 30 * DAY_MS;
      endMs = nowMs;
    }
  }

  return { startMs, endMs };
}

function isWithinBounds(isoStr, startMs, endMs) {
  const ms = Date.parse(isoStr);
  if (!Number.isFinite(ms)) return false;
  if (startMs !== null && ms < startMs) return false;
  if (endMs !== null && ms > endMs) return false;
  return true;
}

function buildChildrenIndex(sessions) {
  const childrenByParent = new Map();
  for (const s of sessions || []) {
    if (!s || !s.conversationId || !s.parentConversationId) continue;
    let children = childrenByParent.get(s.parentConversationId);
    if (!children) {
      children = [];
      childrenByParent.set(s.parentConversationId, children);
    }
    children.push(s.conversationId);
  }
  return childrenByParent;
}

function collectFromIndex(childrenByParent, rootConversationId) {
  const ids = new Set();
  if (!rootConversationId) return ids;
  ids.add(rootConversationId);
  const stack = [rootConversationId];
  while (stack.length > 0) {
    const cur = stack.pop();
    const children = childrenByParent.get(cur);
    if (!children) continue;
    for (const childId of children) {
      if (!ids.has(childId)) {
        ids.add(childId);
        stack.push(childId);
      }
    }
  }
  return ids;
}

/**
 * Recursively collects `rootConversationId` and all descendant subagent conversation IDs
 * linked via `parentConversationId`.
 *
 * @param {Array<{ conversationId: string, parentConversationId?: string }>} sessions
 * @param {string} rootConversationId
 * @returns {Set<string>}
 */
function collectConversationTreeIds(sessions, rootConversationId) {
  if (!rootConversationId) return new Set();
  return collectFromIndex(buildChildrenIndex(sessions), rootConversationId);
}

/**
 * Returns top-level (non-subagent) conversations sorted newest-first, annotated with
 * recursive descendant `subagentCount`.
 *
 * @param {Array<any>} sessions
 */
function getTopLevelConversations(sessions) {
  const list = Array.isArray(sessions) ? sessions : [];
  const childrenByParent = buildChildrenIndex(list);
  const topLevel = list.filter((s) => s && !s.parentConversationId && !(Number(s.nestingDepth) > 0));
  return topLevel
    .map((s) => {
      const treeIds = collectFromIndex(childrenByParent, s.conversationId);
      return {
        ...s,
        subagentCount: Math.max(0, treeIds.size - 1)
      };
    })
    .sort((a, b) => {
      const am = String(a.lastModifiedUtc || '');
      const bm = String(b.lastModifiedUtc || '');
      return bm < am ? -1 : bm > am ? 1 : 0;
    });
}

/**
 * Filters a telemetry snapshot by optional conversation tree and/or date range.
 *
 * @param {{ turns?: any[], sessions?: any[], quotaSnapshots?: any[] }} snapshot
 * @param {{
 *   conversationId?: string,
 *   dateRange?: string,
 *   sinceUtc?: string,
 *   untilUtc?: string,
 *   now?: Date | number | string
 * }} [options]
 */
function filterSnapshot(snapshot, options = {}) {
  let sessions = Array.isArray(snapshot && snapshot.sessions) ? snapshot.sessions.slice() : [];
  let turns = Array.isArray(snapshot && snapshot.turns) ? snapshot.turns.slice() : [];
  let quotaSnapshots = Array.isArray(snapshot && snapshot.quotaSnapshots) ? snapshot.quotaSnapshots.slice() : [];

  if (options.conversationId) {
    const allowedIds = collectConversationTreeIds(sessions, options.conversationId);
    sessions = sessions.filter((s) => allowedIds.has(s.conversationId));
    turns = turns.filter((t) => allowedIds.has(t.conversationId));
  }

  const { startMs, endMs } = resolveDateBounds(options);
  if (startMs !== null || endMs !== null) {
    turns = turns.filter((t) => isWithinBounds(t.observedAtUtc, startMs, endMs));
    const survivingConvIds = new Set(turns.map((t) => t.conversationId));
    sessions = sessions.filter(
      (s) => survivingConvIds.has(s.conversationId) || isWithinBounds(s.lastModifiedUtc, startMs, endMs)
    );
    quotaSnapshots = quotaSnapshots.filter((q) => isWithinBounds(q.capturedAtUtc, startMs, endMs));
  } else if (options.conversationId) {
    // When exporting a single chat without an explicit date cutoff, scope quota snapshots
    // to the conversation's own time span rather than dumping unrelated history.
    let minMs = Infinity;
    let maxMs = -Infinity;
    for (const t of turns) {
      const ms = Date.parse(t.observedAtUtc);
      if (Number.isFinite(ms)) {
        if (ms < minMs) minMs = ms;
        if (ms > maxMs) maxMs = ms;
      }
    }
    for (const s of sessions) {
      const ms = Date.parse(s.lastModifiedUtc);
      if (Number.isFinite(ms)) {
        if (ms < minMs) minMs = ms;
        if (ms > maxMs) maxMs = ms;
      }
    }
    if (Number.isFinite(minMs) && Number.isFinite(maxMs)) {
      quotaSnapshots = quotaSnapshots.filter((q) =>
        isWithinBounds(q.capturedAtUtc, minMs - CONVERSATION_QUOTA_BUFFER_MS, maxMs + CONVERSATION_QUOTA_BUFFER_MS)
      );
    } else {
      quotaSnapshots = [];
    }
  }

  return {
    ...snapshot,
    sessions,
    turns,
    quotaSnapshots
  };
}

module.exports = {
  DATE_RANGE_PRESETS,
  resolveDateBounds,
  collectConversationTreeIds,
  getTopLevelConversations,
  filterSnapshot
};
