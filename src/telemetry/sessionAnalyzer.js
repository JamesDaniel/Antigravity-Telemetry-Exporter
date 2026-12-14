const fs = require('fs');
const path = require('path');
const { getInstallationRoots, parseWorkspaceInfo } = require('./roots');
const { decodeGenMetadata, decodeSubagentRole, decodeInDbWorkspaces } = require('./protobuf');
const {
  openReadOnlyDb,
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

function cmpStr(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function getSummarySignature(summary) {
  if (!summary) return '';
  return [
    summary.last_modified_time || '',
    summary.title || '',
    summary.preview || '',
    summary.workspace_uris || '',
    summary.parent_conversation_id || '',
    summary.nesting_depth ?? '',
    summary.agent_name || '',
    summary.raw_summary_hex || ''
  ].join('\0');
}

function resolveSessionMetadata(dbPath, summary, existingDb = null) {
  let workspaceInfo = summary && summary.workspace_uris
    ? parseWorkspaceInfo(summary.workspace_uris)
    : { workspacePaths: [], workspaceName: '' };

  if (workspaceInfo.workspacePaths.length === 0) {
    const wsBlob = readInDbWorkspaceBlob(dbPath, existingDb);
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

  return {
    workspaceInfo,
    parentConversationId,
    nestingDepth,
    isSubagent,
    subagentRole,
    title
  };
}

/**
 * Analyzes a single conversation database into normalized per-turn and session metrics.
 * Supports incremental `gen_metadata` reads when `prior` state is supplied.
 * Retains per-turn `modelName` so mid-session model switches align with BigQuery billing SKUs.
 *
 * @param {{
 *   dbPath: string,
 *   conversationId: string,
 *   source: string,
 *   rootDir: string,
 *   summary?: Record<string, any> | null,
 *   prior?: { totalRows: number, lastIdx: number, hasSeenCeiling: boolean, result: { session: any, turns: any[] } } | null,
 *   summaryOnlyChange?: boolean,
 *   resolveTurnTimestamp?: (conversationId: string, turnIdx: number, fallbackIso: string) => { observedAtUtc: string, timestampSource: string }
 * }} params
 */
function analyzeConversationDb(params) {
  const { dbPath, conversationId, source, rootDir, summary, prior, summaryOnlyChange, resolveTurnTimestamp } = params;

  const stat = fs.statSync(dbPath);
  const latestMtimeMs = getLatestDbMtimeMs(dbPath, stat);
  const fallbackIso = safeParseIso(summary && summary.last_modified_time, latestMtimeMs);

  // Fast path: only summary catalog metadata changed while DB & WAL files are unchanged
  if (summaryOnlyChange && prior && prior.result) {
    const meta = resolveSessionMetadata(dbPath, summary);
    const updatedTurns = prior.result.turns.map((t) => ({
      ...t,
      workspace: meta.workspaceInfo.workspaceName,
      isSubagent: meta.isSubagent
    }));
    const updatedSession = {
      ...prior.result.session,
      parentConversationId: meta.parentConversationId,
      nestingDepth: meta.nestingDepth,
      subagentRole: meta.subagentRole,
      workspace: meta.workspaceInfo.workspaceName,
      workspacePaths: meta.workspaceInfo.workspacePaths,
      title: meta.title,
      lastModifiedUtc: fallbackIso,
      dbMtimeMs: latestMtimeMs
    };
    return {
      status: 'ok',
      totalRows: prior.totalRows,
      lastIdx: prior.lastIdx,
      hasSeenCeiling: prior.hasSeenCeiling,
      activityState: prior.activityState,
      result: { session: updatedSession, turns: updatedTurns }
    };
  }

  const db = openReadOnlyDb(dbPath);
  if (!db) return { status: 'error', result: null };

  try {
    let useIncremental = Boolean(prior && prior.result && typeof prior.lastIdx === 'number' && prior.lastIdx >= 0);
    let genResult = readGenMetadataRows(dbPath, useIncremental ? prior.lastIdx : -1, db);
    if (!genResult) return { status: 'error', result: null };

    // Rows deleted or table rewritten with lower indices: rebuild from scratch (mirrors Antigravity-Telemetry)
    if (useIncremental && (genResult.totalRows < prior.totalRows || genResult.maxIdx < prior.lastIdx)) {
      useIncremental = false;
      genResult = readGenMetadataRows(dbPath, -1, db);
      if (!genResult) return { status: 'error', result: null };
    }

    if (!useIncremental && genResult.rows.length === 0) {
      return { status: 'empty', totalRows: 0, lastIdx: -1, hasSeenCeiling: false, activityState: null, result: null };
    }

    const meta = resolveSessionMetadata(dbPath, summary, db);
    const { workspaceInfo, parentConversationId, nestingDepth, isSubagent, subagentRole, title } = meta;

    const priorSession = useIncremental ? prior.result.session : null;
    let lastKnownModel = priorSession ? prior.result.session.modelName : 'unknown';
    let lastKnownModelDisplayName = useIncremental && prior.result.turns.length > 0
      ? (prior.result.turns[prior.result.turns.length - 1].modelDisplayName || '')
      : '';
    let lastKnownThinkingLevel = useIncremental && prior.result.turns.length > 0
      ? (prior.result.turns[prior.result.turns.length - 1].thinkingLevel || '')
      : '';
    let lastKnownCeiling = useIncremental && prior.result.turns.length > 0
      ? prior.result.turns[prior.result.turns.length - 1].contextCeiling
      : 256000;
    let hasSeenCeiling = useIncremental ? Boolean(prior.hasSeenCeiling) : false;

    let totalNonCachedInput = priorSession ? priorSession.totalNonCachedInput : 0;
    let totalCachedInput = priorSession ? priorSession.totalCachedInput : 0;
    let totalOutput = priorSession ? priorSession.totalOutput : 0;
    let totalThinking = priorSession ? priorSession.totalThinking : 0;
    let totalResponse = priorSession ? priorSession.totalResponse : 0;
    let peakContext = priorSession ? priorSession.peakContext : 0;

    const turns = useIncremental
      ? prior.result.turns.map((t) => ({
        ...t,
        workspace: workspaceInfo.workspaceName,
        isSubagent
      }))
      : [];

    for (const row of genResult.rows) {
      const decoded = decodeGenMetadata(row.data);
      if (!decoded) continue;

      if (decoded.modelName) lastKnownModel = decoded.modelName;
      if (decoded.modelDisplayName) {
        lastKnownModelDisplayName = decoded.modelDisplayName;
        lastKnownThinkingLevel = decoded.thinkingLevel || '';
      }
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
        modelDisplayName: decoded.modelDisplayName || lastKnownModelDisplayName,
        thinkingLevel: decoded.modelDisplayName ? (decoded.thinkingLevel || '') : lastKnownThinkingLevel,
        lastStepIndex: typeof decoded.lastStepIndex === 'number' ? decoded.lastStepIndex : null,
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

    if (turns.length === 0) {
      return { status: 'empty', totalRows: genResult.totalRows, lastIdx: genResult.maxIdx, hasSeenCeiling, activityState: null, result: null };
    }

    const compactionsCount = reconcileCompactions(turns);
    const { activity, state: activityState } = extractSessionActivity(dbPath, {
      rootDir,
      conversationId,
      db,
      priorState: useIncremental ? prior.activityState : null,
      returnState: true
    });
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

    return {
      status: 'ok',
      totalRows: genResult.totalRows,
      lastIdx: genResult.maxIdx,
      hasSeenCeiling,
      activityState,
      result: { session, turns }
    };
  } finally {
    try {
      db.close();
    } catch {
      // Ignore close errors
    }
  }
}

/**
 * Collects normalized sessions and turns across all discovered Antigravity roots,
 * with an optional in-memory cache keyed on `(mtimeMs, size, walSignature)`.
 *
 * @param {{
 *   dataSource?: string,
 *   homeDir?: string,
 *   minMtimeMs?: number,
 *   conversationIds?: string[] | Set<string>,
 *   cache?: Map<string, { sig: string, dbSig?: string, totalRows?: number, lastIdx?: number, hasSeenCeiling?: boolean, result: { session: any, turns: any[] } | null }>,
 *   resolveTurnTimestamp?: (conversationId: string, turnIdx: number, fallbackIso: string) => { observedAtUtc: string, timestampSource: string }
 * }} [options]
 */
function collectLocalTelemetry(options = {}) {
  const roots = getInstallationRoots({ dataSource: options.dataSource, homeDir: options.homeDir });
  const cache = options.cache || new Map();
  const minMtimeMs = typeof options.minMtimeMs === 'number' && Number.isFinite(options.minMtimeMs)
    ? options.minMtimeMs
    : null;
  const convIdSet = options.conversationIds ? new Set(options.conversationIds) : null;
  const isPartialScan = Boolean(convIdSet || minMtimeMs !== null);
  const activeRootIds = new Set(roots.map((r) => r.id));
  let summariesCache = summaryCacheByMap.get(cache);
  if (!summariesCache) {
    summariesCache = new Map();
    summaryCacheByMap.set(cache, summariesCache);
  }
  const sessions = [];
  const turns = [];
  const scannedRootIds = new Set();
  const seenCacheKeys = new Set();

  for (const root of roots) {
    if (!fs.existsSync(root.convDir)) continue;

    let entries = [];
    try {
      entries = fs.readdirSync(root.convDir).filter((f) => f.endsWith('.db'));
      scannedRootIds.add(root.id);
    } catch {
      continue;
    }

    const presentConvIds = new Set();
    const candidates = [];
    for (const file of entries) {
      const conversationId = path.basename(file, '.db');
      presentConvIds.add(conversationId);
      if (convIdSet && !convIdSet.has(conversationId)) continue;

      const dbPath = path.join(root.convDir, file);
      let stat;
      try {
        stat = fs.statSync(dbPath);
      } catch {
        continue;
      }

      if (minMtimeMs !== null && getLatestDbMtimeMs(dbPath, stat) < minMtimeMs) {
        continue;
      }

      candidates.push({ conversationId, dbPath, stat });
    }

    // Remove deleted conversations if they were explicitly targeted in a partial scan
    if (convIdSet) {
      for (const targetId of convIdSet) {
        if (!presentConvIds.has(targetId)) {
          cache.delete(`${root.id}:${targetId}`);
        }
      }
    }

    if (candidates.length === 0) continue;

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

    for (const { conversationId, dbPath, stat } of candidates) {
      const walSig = getWalSignature(dbPath);
      const summary = summaryMap.get(conversationId) || null;
      const summarySig = getSummarySignature(summary);
      const dbSig = `${stat.mtimeMs}:${stat.size}:${walSig}`;
      const cacheKey = `${root.id}:${conversationId}`;
      const sig = `${dbSig}:${summarySig}`;
      seenCacheKeys.add(cacheKey);

      let analyzed;
      const cached = cache.get(cacheKey);
      if (cached && cached.sig === sig) {
        analyzed = cached.result;
      } else {
        const summaryOnlyChange = Boolean(cached && cached.dbSig === dbSig && cached.result);
        const outcome = analyzeConversationDb({
          dbPath,
          conversationId,
          source: root.id,
          rootDir: root.rootDir,
          summary,
          prior: cached && cached.result ? cached : null,
          summaryOnlyChange,
          resolveTurnTimestamp: options.resolveTurnTimestamp
        });
        if (outcome.status === 'ok' || outcome.status === 'empty') {
          analyzed = outcome.result;
          cache.set(cacheKey, {
            sig,
            dbSig,
            totalRows: outcome.totalRows,
            lastIdx: outcome.lastIdx,
            hasSeenCeiling: outcome.hasSeenCeiling,
            activityState: outcome.activityState,
            result: analyzed
          });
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

  if (isPartialScan) {
    // Include previously cached sessions/turns from active roots outside this partial scan's filter
    for (const [key, cached] of cache.entries()) {
      if (seenCacheKeys.has(key) || !cached || !cached.result) continue;
      const colonIdx = key.indexOf(':');
      const rootId = colonIdx >= 0 ? key.slice(0, colonIdx) : '';
      if (!activeRootIds.has(rootId)) continue;
      sessions.push(cached.result.session);
      for (const t of cached.result.turns) {
        turns.push(t);
      }
    }
  } else {
    // Drop cache entries for conversations deleted from scanned roots
    for (const key of cache.keys()) {
      const colonIdx = key.indexOf(':');
      const rootId = colonIdx >= 0 ? key.slice(0, colonIdx) : '';
      if (scannedRootIds.has(rootId) && !seenCacheKeys.has(key)) {
        cache.delete(key);
      }
    }
  }

  sessions.sort((a, b) => cmpStr(b.lastModifiedUtc, a.lastModifiedUtc));
  turns.sort((a, b) =>
    cmpStr(a.observedAtUtc, b.observedAtUtc) ||
    cmpStr(a.conversationId, b.conversationId) ||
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
