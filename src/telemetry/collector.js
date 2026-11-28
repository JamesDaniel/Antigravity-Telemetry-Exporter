const os = require('os');
const path = require('path');
const { setCustomSqlitePath } = require('./sqliteReader');
const { collectLocalTelemetry } = require('./sessionAnalyzer');
const { createTurnTimestampStore } = require('./turnTimestampStore');
const { createTelemetryWatchers } = require('./watchers');
const { createQuotaClient } = require('./quotaClient');
const { createQuotaStore } = require('./quotaStore');

const LIVE_RECENCY_WINDOW_MS = 5 * 60 * 1000;
const MAX_LIVE_NEW_TURNS_PER_CONVERSATION = 10;

/**
 * Coordinates local SQLite/Protobuf collection, real-time turn timestamping,
 * filesystem watchers, and live Language Server quota snapshots.
 *
 * @param {{
 *   storageDir?: string,
 *   globalState?: { get: (k: string) => any, update: (k: string, v: any) => any },
 *   getSettings: () => any,
 *   logger: { info: (m: string) => void, warn: (m: string) => void, error: (m: string) => void },
 *   onUpdate?: (snapshot: any) => void
 * }} deps
 */
function createTelemetryCollector(deps) {
  const storageDir = deps.storageDir || path.join(os.tmpdir(), 'antigravity-telemetry-exporter');
  const analysisCache = new Map();
  const seenTurnKeys = new Set();

  const turnTimestampStore = createTurnTimestampStore(storageDir);
  const quotaStore = createQuotaStore(storageDir);
  const quotaClient = createQuotaClient({ globalState: deps.globalState });

  let watchers = null;
  let quotaTimer = null;
  let initialized = false;
  let refreshing = false;
  let refreshingQuota = false;
  let disposed = false;
  let lastLocal = { collectedAtUtc: new Date().toISOString(), roots: [], sessions: [], turns: [] };
  let lastQuota = { isLive: false, capturedAtUtc: '', buckets: [], availableModels: [] };

  function notify() {
    if (disposed) return;
    if (typeof deps.onUpdate === 'function') {
      deps.onUpdate({
        collectedAtUtc: lastLocal.collectedAtUtc,
        roots: lastLocal.roots,
        sessions: lastLocal.sessions,
        turns: lastLocal.turns,
        quota: lastQuota
      });
    }
  }

  function refreshLocal(markNewTurnsLive = false) {
    if (disposed || refreshing) return lastLocal;
    refreshing = true;
    try {
      const settings = deps.getSettings();
      setCustomSqlitePath(settings.sqlitePath || '');

      const res = collectLocalTelemetry({
        dataSource: settings.dataSource,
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
        const lastModMs = sessionActivityMsById.get(cid);
        const isRecent = Number.isFinite(lastModMs) && lastModMs > 0 && Math.abs(nowMs - lastModMs) <= LIVE_RECENCY_WINDOW_MS;
        if (!isRecent || newTurns.length > MAX_LIVE_NEW_TURNS_PER_CONVERSATION) {
          continue;
        }
        for (const t of newTurns) {
          const liveIso = turnTimestampStore.recordLiveTurn(t.conversationId, t.turnIdx, nowIso);
          t.observedAtUtc = liveIso;
          t.timestampSource = 'live';
        }
      }

      initialized = true;
      lastLocal = res;
      notify();
      return res;
    } finally {
      refreshing = false;
    }
  }

  async function refreshQuota() {
    const settings = deps.getSettings();
    if (disposed || !settings.enableQuotaPolling || refreshingQuota) return lastQuota;
    refreshingQuota = true;
    try {
      const res = await quotaClient.fetchLiveQuota();
      if (disposed) return lastQuota;
      lastQuota = res;
      if (res.isLive && res.buckets.length > 0) {
        quotaStore.recordBuckets(res.buckets);
      }
      notify();
      return res;
    } catch (err) {
      deps.logger.warn(`Quota poll failed: ${err && err.message ? err.message : String(err)}`);
      return lastQuota;
    } finally {
      refreshingQuota = false;
    }
  }

  function getSnapshot() {
    return {
      collectedAtUtc: lastLocal.collectedAtUtc,
      roots: lastLocal.roots,
      sessions: lastLocal.sessions,
      turns: lastLocal.turns,
      quota: lastQuota,
      quotaSnapshots: quotaStore.getCached()
    };
  }

  function stopRuntime() {
    if (quotaTimer) {
      clearInterval(quotaTimer);
      quotaTimer = null;
    }
    if (watchers) {
      watchers.dispose();
      watchers = null;
    }
  }

  function start() {
    if (disposed) return;
    stopRuntime();
    const settings = deps.getSettings();
    if (!settings.enabled) return;

    const initial = refreshLocal(false);
    watchers = createTelemetryWatchers(initial.roots, {
      onChange: () => {
        refreshLocal(true);
      }
    });

    if (settings.enableQuotaPolling) {
      refreshQuota();
      const intervalMs = Math.max(15, Number(settings.quotaRefreshIntervalSeconds) || 60) * 1000;
      quotaTimer = setInterval(() => {
        refreshQuota();
      }, intervalMs);
      if (typeof quotaTimer.unref === 'function') quotaTimer.unref();
    }
  }

  function restart() {
    if (disposed) return;
    stopRuntime();
    analysisCache.clear();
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
    refreshQuota,
    getSnapshot,
    getQuota: () => lastQuota,
    dispose
  };
}

module.exports = { createTelemetryCollector };
