const fs = require('fs');
const path = require('path');
const { getInstallationRoots, parseWorkspaceInfo } = require('./roots');
const { decodeGenMetadata, decodeSubagentRole, decodeInDbWorkspaces } = require('./protobuf');
const {
  getWalSignature,
  readConversationSummaries,
  readGenMetadataRows,
  readInDbWorkspaceBlob
} = require('./sqliteReader');
const { extractSessionActivity } = require('./activityReader');

const COMPACTION_DROP_THRESHOLD = 10000;
const REBOUND_RATIO = 0.85;
const summaryCacheByMap = new WeakMap();

/**
 * Reconciles true context compactions across a turn timeline, filtering out transient
 * single-turn planner V-dips that rebound to >= 85% within 2 turns.
 *
 * Adapted from Antigravity-Telemetry (MIT).
 *
 * @param {Array<{ contextTokens: number, isCompacted: boolean, compactedAmount: number }>} turns
 */
function reconcileCompactions(turns) {
  let compactionsCount = 0;
  for (let i = 0; i < turns.length; i++) {
    const curr = turns[i];
    const prev = i > 0 ? turns[i - 1] : null;
    let compacted = false;
    let amount = 0;

    if (prev && prev.contextTokens > 0 && curr.contextTokens < prev.contextTokens - COMPACTION_DROP_THRESHOLD) {
      const drop = prev.contextTokens - curr.contextTokens;
      const next1 = i + 1 < turns.length ? turns[i + 1] : null;
      const next2 = i + 2 < turns.length ? turns[i + 2] : null;
      const isTransient = Boolean(
        (next1 && next1.contextTokens >= prev.contextTokens * REBOUND_RATIO) ||
        (next2 && next2.contextTokens >= prev.contextTokens * REBOUND_RATIO)
      );
      if (!isTransient) {
        compacted = true;
        amount = drop;
        compactionsCount++;
      }
    }
    curr.isCompacted = compacted;
    curr.compactedAmount = amount;
  }
  return compactionsCount;
}

function safeParseIso(raw, fallbackMs) {
  if (raw !== undefined && raw !== null && raw !== '') {
    const ms = typeof raw === 'number' ? raw : Date.parse(raw);
    if (Number.isFinite(ms)) return new Date(ms).toISOString();
  }
  return new Date(fallbackMs).toISOString();
}

function getLatestDbMtimeMs(dbPath, stat) {
  let latest = stat ? stat.mtimeMs : Date.now();
  try {
    const walStat = fs.statSync(`${dbPath}-wal`);
    if (walStat.mtimeMs > latest) latest = walStat.mtimeMs;
  } catch {
    // No WAL file
  }
  return latest;
}

/**
 * Analyzes a single conversation database into normalized per-turn and session metrics.
 * Retains per-turn `modelName` so mid-session model switches align with BigQuery billing SKUs.
 *
 * @param {{
 *   dbPath: string,
 *   conversationId: string,
 *   source: string,
 *   rootDir: string,
 *   summary?: Record<string, any> | null,
 *   resolveTurnTimestamp?: (conversationId: string, turnIdx: number, fallbackIso: string) => { observedAtUtc: string, timestampSource: string }
 * }} params
 */
function analyzeConversationDb(params) {
  const { dbPath, conversationId, source, rootDir, summary, resolveTurnTimestamp } = params;
  const genResult = readGenMetadataRows(dbPath);
  if (!genResult) return { status: 'error', result: null };
  if (genResult.rows.length === 0) return { status: 'empty', result: null };

  const stat = fs.statSync(dbPath);
  const latestMtimeMs = getLatestDbMtimeMs(dbPath, stat);
  const fallbackIso = safeParseIso(summary && summary.last_modified_time, latestMtimeMs);

  let workspaceInfo = summary && summary.workspace_uris
    ? parseWorkspaceInfo(summary.workspace_uris)
    : { workspacePaths: [], workspaceName: '' };

  if (workspaceInfo.workspacePaths.length === 0) {
    const wsBlob = readInDbWorkspaceBlob(dbPath);
    const inDbUris = decodeInDbWorkspaces(wsBlob);
    if (inDbUris.length > 0) {
      workspaceInfo = parseWorkspaceInfo(inDbUris);
    }
  }

  const parentConversationId = (summary && summary.parent_conversation_id) || '';
  const nestingDepth = Number((summary && summary.nesting_depth) || 0);
  const isSubagent = Boolean(parentConversationId || nestingDepth > 0);
  const subagentRole = (summary && summary.raw_summary_hex ? decodeSubagentRole(summary.raw_summary_hex) : '') ||
    (summary && summary.agent_name) || '';
  const title = (summary && (summary.title || summary.preview)) || '';

  let lastKnownModel = 'unknown';
  let lastKnownCeiling = 256000;
  let hasSeenCeiling = false;

  let totalNonCachedInput = 0;
  let totalCachedInput = 0;
  let totalOutput = 0;
  let totalThinking = 0;
  let totalResponse = 0;
  let peakContext = 0;

  const turns = [];

  for (const row of genResult.rows) {
    const decoded = decodeGenMetadata(row.data);
    if (!decoded) continue;

    if (decoded.modelName) lastKnownModel = decoded.modelName;
    if (decoded.contextCeiling !== null) {
      lastKnownCeiling = decoded.contextCeiling;
      hasSeenCeiling = true;
    } else if (!hasSeenCeiling) {
      lastKnownCeiling = 256000;
    }

    const totalInput = decoded.nonCachedInput + decoded.cachedInput;
    const contextTokens = decoded.contextTokens !== null ? decoded.contextTokens : totalInput;

    totalNonCachedInput += decoded.nonCachedInput;
    totalCachedInput += decoded.cachedInput;
    totalOutput += decoded.outputTokens;
    totalThinking += decoded.thinkingTokens;
    totalResponse += decoded.responseTokens;
    if (contextTokens > peakContext) peakContext = contextTokens;

    const ts = typeof resolveTurnTimestamp === 'function'
      ? resolveTurnTimestamp(conversationId, row.idx, fallbackIso)
      : { observedAtUtc: fallbackIso, timestampSource: 'session_mtime' };

    turns.push({
      observedAtUtc: ts.observedAtUtc,
      timestampSource: ts.timestampSource,
      conversationId,
      turnIdx: row.idx,
      modelName: decoded.modelName || lastKnownModel,
      workspace: workspaceInfo.workspaceName,
      source,
      isSubagent,
      nonCachedInput: decoded.nonCachedInput,
      cachedInput: decoded.cachedInput,
      outputTokens: decoded.outputTokens,
      thinkingTokens: decoded.thinkingTokens,
      responseTokens: decoded.responseTokens,
      contextTokens,
      contextCeiling: lastKnownCeiling,
      isCompacted: false,
      compactedAmount: 0
    });
  }

  if (turns.length === 0) return { status: 'empty', result: null };

  const compactionsCount = reconcileCompactions(turns);
  const activity = extractSessionActivity(dbPath, { rootDir, conversationId });
  if (activity.assistantResponses === 0 && turns.length > 0) {
    activity.assistantResponses = turns.length;
  }

  const totalInput = totalNonCachedInput + totalCachedInput;
  const cacheVolumeRate = totalInput > 0 ? Number(((totalCachedInput / totalInput) * 100).toFixed(1)) : 0;

  const session = {
    conversationId,
    parentConversationId,
    nestingDepth,
    subagentRole,
    workspace: workspaceInfo.workspaceName,
    workspacePaths: workspaceInfo.workspacePaths,
    source,
    title,
    lastModifiedUtc: fallbackIso,
    dbMtimeMs: latestMtimeMs,
    calls: turns.length,
    modelName: lastKnownModel,
    totalNonCachedInput,
    totalCachedInput,
    totalOutput,
    totalThinking,
    totalResponse,
    peakContext,
    compactionsCount,
    cacheVolumeRate,
    ...activity
  };

  return { status: 'ok', result: { session, turns } };
}

/**
 * Collects normalized sessions and turns across all discovered Antigravity roots,
 * with an optional in-memory cache keyed on `(mtimeMs, size, walSignature)`.
 *
 * @param {{
 *   dataSource?: string,
 *   homeDir?: string,
 *   cache?: Map<string, { sig: string, result: { session: any, turns: any[] } }>,
 *   resolveTurnTimestamp?: (conversationId: string, turnIdx: number, fallbackIso: string) => { observedAtUtc: string, timestampSource: string }
 * }} [options]
 */
function collectLocalTelemetry(options = {}) {
  const roots = getInstallationRoots({ dataSource: options.dataSource, homeDir: options.homeDir });
  const cache = options.cache || new Map();
  let summariesCache = summaryCacheByMap.get(cache);
  if (!summariesCache) {
    summariesCache = new Map();
    summaryCacheByMap.set(cache, summariesCache);
  }
  const sessions = [];
  const turns = [];

  for (const root of roots) {
    if (!fs.existsSync(root.convDir)) continue;

    let summaryMap = new Map();
    if (root.summariesDb && fs.existsSync(root.summariesDb)) {
      let sumStat = null;
      try {
        sumStat = fs.statSync(root.summariesDb);
      } catch {
        sumStat = null;
      }
      const sumSig = sumStat ? `${sumStat.mtimeMs}:${sumStat.size}:${getWalSignature(root.summariesDb)}` : 'missing';
      const cachedSum = summariesCache.get(root.id);
      if (cachedSum && cachedSum.sig === sumSig) {
        summaryMap = cachedSum.result;
      } else {
        const summaryRes = readConversationSummaries(root.summariesDb);
        if (summaryRes.status === 'ok' || summaryRes.status === 'empty') {
          for (const row of summaryRes.rows) {
            if (row.conversation_id) summaryMap.set(row.conversation_id, row);
          }
          summariesCache.set(root.id, { sig: sumSig, result: summaryMap });
        } else if (cachedSum) {
          // DB temporarily locked — keep last known summaries instead of blanking metadata
          summaryMap = cachedSum.result;
        }
      }
    }

    let entries = [];
    try {
      entries = fs.readdirSync(root.convDir).filter((f) => f.endsWith('.db'));
    } catch {
      continue;
    }

    for (const file of entries) {
      const conversationId = path.basename(file, '.db');
      const dbPath = path.join(root.convDir, file);
      let stat;
      try {
        stat = fs.statSync(dbPath);
      } catch {
        continue;
      }

      const walSig = getWalSignature(dbPath);
      const summary = summaryMap.get(conversationId) || null;
      const summarySig = summary ? `${summary.last_modified_time || ''}:${summary.title || ''}` : '';
      const cacheKey = `${root.id}:${conversationId}`;
      const sig = `${stat.mtimeMs}:${stat.size}:${walSig}:${summarySig}`;

      let analyzed;
      const cached = cache.get(cacheKey);
      if (cached && cached.sig === sig) {
        analyzed = cached.result;
      } else {
        const outcome = analyzeConversationDb({
          dbPath,
          conversationId,
          source: root.id,
          rootDir: root.rootDir,
          summary,
          resolveTurnTimestamp: options.resolveTurnTimestamp
        });
        if (outcome.status === 'ok' || outcome.status === 'empty') {
          analyzed = outcome.result;
          cache.set(cacheKey, { sig, result: analyzed });
        } else {
          // Transient SQLite lock/error: retain previous cached result if any and retry next cycle
          analyzed = cached ? cached.result : null;
        }
      }

      if (analyzed) {
        sessions.push(analyzed.session);
        for (const t of analyzed.turns) {
          turns.push(t);
        }
      }
    }
  }

  sessions.sort((a, b) => b.lastModifiedUtc.localeCompare(a.lastModifiedUtc));
  turns.sort((a, b) =>
    a.observedAtUtc.localeCompare(b.observedAtUtc) ||
    a.conversationId.localeCompare(b.conversationId) ||
    a.turnIdx - b.turnIdx
  );

  return {
    collectedAtUtc: new Date().toISOString(),
    roots,
    sessions,
    turns
  };
}

module.exports = {
  reconcileCompactions,
  analyzeConversationDb,
  collectLocalTelemetry
};
