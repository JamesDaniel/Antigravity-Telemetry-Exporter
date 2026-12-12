const os = require('os');
const path = require('path');
const { collectLocalTelemetry } = require('./sessionAnalyzer');
const { createTurnTimestampStore } = require('./turnTimestampStore');
const { createTelemetryWatchers } = require('./watchers');

const LIVE_RECENCY_WINDOW_MS = 5 * 60 * 1000;
const MAX_LIVE_NEW_TURNS_PER_CONVERSATION = 10;

/**
 * Coordinates local SQLite/Protobuf collection, real-time turn timestamping,
 * and filesystem watchers.
 *
 * @param {{
 *   storageDir?: string,
 *   getSettings: () => any,
 *   logger: { info: (m: string) => void, warn: (m: string) => void, error: (m: string) => void },
 *   onUpdate?: (snapshot: any) => void
 * }} deps
 */
function createTelemetryCollector(deps) {
  const storageDir = deps.storageDir || path.join(os.tmpdir(), 'antigravity-telemetry-exporter');
  const analysisCache = new Map();
  const seenTurnKeys = new Set();
  const baselinedConversations = new Set();

  const turnTimestampStore = createTurnTimestampStore(storageDir, { lazy: true });

  let watchers = null;
  let initialized = false;
  let hasFullHistory = false;
  let refreshing = false;
  let disposed = false;
  let lastLocal = { collectedAtUtc: new Date().toISOString(), roots: [], sessions: [], turns: [] };

  function notify() {
    if (disposed) return;
    if (typeof deps.onUpdate === 'function') {
      deps.onUpdate({
        collectedAtUtc: lastLocal.collectedAtUtc,
        roots: lastLocal.roots,
        sessions: lastLocal.sessions,
        turns: lastLocal.turns,
        hasFullHistory
      });
    }
  }

  function refreshLocal(markNewTurnsLive = false, scanOptions = {}) {
    if (disposed || refreshing) return lastLocal;
    refreshing = true;
    try {
      const settings = deps.getSettings();
      const isFullScan = !scanOptions.minMtimeMs && !scanOptions.conversationIds;
      const res = collectLocalTelemetry({
        dataSource: settings.dataSource,
        minMtimeMs: scanOptions.minMtimeMs,
        conversationIds: scanOptions.conversationIds,
        cache: analysisCache,
        resolveTurnTimestamp: (cid, idx, fallbackIso) =>
          turnTimestampStore.resolveTurnTimestamp(cid, idx, fallbackIso)
      });

      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const sessionActivityMsById = new Map();
      for (const s of res.sessions) {
        const modMs = Date.parse(s.lastModifiedUtc);
        const dbMs = typeof s.dbMtimeMs === 'number' ? s.dbMtimeMs : 0;
        sessionActivityMsById.set(s.conversationId, Math.max(Number.isFinite(modMs) ? modMs : 0, dbMs));
      }

      // Group newly-seen turns by conversation so we don't stamp bulk historical backfills as live
      const unseenByConv = new Map();
      for (const t of res.turns) {
        const key = `${t.conversationId}:${t.turnIdx}`;
        if (!seenTurnKeys.has(key)) {
          seenTurnKeys.add(key);
          if (markNewTurnsLive && initialized) {
            let list = unseenByConv.get(t.conversationId);
            if (!list) {
              list = [];
              unseenByConv.set(t.conversationId, list);
            }
            list.push(t);
          }
        }
      }

      for (const [cid, newTurns] of unseenByConv.entries()) {
        const wasBaselined = baselinedConversations.has(cid);
        const lastModMs = sessionActivityMsById.get(cid);
        const isRecent = Number.isFinite(lastModMs) && lastModMs > 0 && Math.abs(nowMs - lastModMs) <= LIVE_RECENCY_WINDOW_MS;
        if (!isRecent || newTurns.length > MAX_LIVE_NEW_TURNS_PER_CONVERSATION || (!wasBaselined && newTurns.length > 1)) {
          continue;
        }
        for (const t of newTurns) {
          const liveIso = turnTimestampStore.recordLiveTurn(t.conversationId, t.turnIdx, nowIso);
          t.observedAtUtc = liveIso;
          t.timestampSource = 'live';
        }
      }

      for (const s of res.sessions) {
        baselinedConversations.add(s.conversationId);
      }

      initialized = true;
      if (isFullScan) hasFullHistory = true;
      lastLocal = res;
      notify();
      return res;
    } finally {
      refreshing = false;
    }
  }

  function getSnapshot() {
    return {
      collectedAtUtc: lastLocal.collectedAtUtc,
      roots: lastLocal.roots,
      sessions: lastLocal.sessions,
      turns: lastLocal.turns,
      hasFullHistory
    };
  }

  function stopRuntime() {
    if (watchers) {
      watchers.dispose();
      watchers = null;
    }
  }

  function ensureRecentLoaded() {
    if (initialized) return lastLocal;
    return refreshLocal(false, { minMtimeMs: Date.now() - LIVE_RECENCY_WINDOW_MS });
  }

  function ensureHistoryLoaded(scanOptions = {}) {
    if (hasFullHistory) return lastLocal;
    return refreshLocal(false, scanOptions);
  }

  function start() {
    if (disposed) return;
    stopRuntime();
    const settings = deps.getSettings();
    if (!settings.enabled) return;

    // Only baseline active conversations from the last 5 minutes at startup;
    // older history is loaded on demand when the user requests it or exports.
    const initial = initialized
      ? lastLocal
      : refreshLocal(false, { minMtimeMs: Date.now() - LIVE_RECENCY_WINDOW_MS });
    watchers = createTelemetryWatchers(initial.roots, {
      onChange: (event) => {
        if (event && event.kind === 'conversation') {
          const files = Array.isArray(event.filenames) && event.filenames.length > 0
            ? event.filenames
            : (event.filename ? [event.filename] : []);
          const cids = [...new Set(files.map((f) => f.replace(/\.db(-wal|-journal)?$/, '')).filter(Boolean))];
          if (cids.length > 0) {
            refreshLocal(true, { conversationIds: cids });
          } else {
            refreshLocal(true);
          }
        } else if (event && event.kind === 'summaries') {
          if (hasFullHistory) {
            refreshLocal(true);
          } else {
            refreshLocal(true, { minMtimeMs: Date.now() - LIVE_RECENCY_WINDOW_MS });
          }
        } else {
          refreshLocal(true);
        }
      }
    });
  }

  function restart() {
    if (disposed) return;
    stopRuntime();
    analysisCache.clear();
    seenTurnKeys.clear();
    baselinedConversations.clear();
    initialized = false;
    hasFullHistory = false;
    lastLocal = { collectedAtUtc: new Date().toISOString(), roots: [], sessions: [], turns: [] };
    start();
  }

  function dispose() {
    disposed = true;
    stopRuntime();
    turnTimestampStore.dispose();
  }

  return {
    start,
    restart,
    refreshLocal,
    ensureRecentLoaded,
    ensureHistoryLoaded,
    hasFullHistory: () => hasFullHistory,
    getSnapshot,
    dispose
  };
}

module.exports = { createTelemetryCollector };
