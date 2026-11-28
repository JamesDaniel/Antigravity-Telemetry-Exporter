const os = require('os');
const path = require('path');
const { setCustomSqlitePath } = require('./sqliteReader');
const { collectLocalTelemetry } = require('./sessionAnalyzer');
const { createTurnTimestampStore } = require('./turnTimestampStore');
const { createTelemetryWatchers } = require('./watchers');
const { createQuotaClient } = require('./quotaClient');
const { createQuotaStore } = require('./quotaStore');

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
  let lastLocal = { collectedAtUtc: new Date().toISOString(), roots: [], sessions: [], turns: [] };
  let lastQuota = { isLive: false, capturedAtUtc: '', buckets: [], availableModels: [] };

  function notify() {
    if (typeof deps.onUpdate === 'function') {
      deps.onUpdate(getSnapshot());
    }
  }

  function refreshLocal(markNewTurnsLive = false) {
    const settings = deps.getSettings();
    setCustomSqlitePath(settings.sqlitePath || '');

    const res = collectLocalTelemetry({
      dataSource: settings.dataSource,
      cache: analysisCache,
      resolveTurnTimestamp: (cid, idx, fallbackIso) =>
        turnTimestampStore.resolveTurnTimestamp(cid, idx, fallbackIso)
    });

    const nowIso = new Date().toISOString();
    for (const t of res.turns) {
      const key = `${t.conversationId}:${t.turnIdx}`;
      if (!seenTurnKeys.has(key)) {
        seenTurnKeys.add(key);
        if (markNewTurnsLive && initialized) {
          const liveIso = turnTimestampStore.recordLiveTurn(t.conversationId, t.turnIdx, nowIso);
          t.observedAtUtc = liveIso;
          t.timestampSource = 'live';
        }
      }
    }

    initialized = true;
    lastLocal = res;
    notify();
    return res;
  }

  async function refreshQuota() {
    const settings = deps.getSettings();
    if (!settings.enableQuotaPolling) return lastQuota;
    try {
      const res = await quotaClient.fetchLiveQuota();
      lastQuota = res;
      if (res.isLive && res.buckets.length > 0) {
        quotaStore.recordBuckets(res.buckets);
      }
      notify();
      return res;
    } catch (err) {
      deps.logger.warn(`Quota poll failed: ${err && err.message ? err.message : String(err)}`);
      return lastQuota;
    }
  }

  function getSnapshot() {
    return {
      collectedAtUtc: lastLocal.collectedAtUtc,
      roots: lastLocal.roots,
      sessions: lastLocal.sessions,
      turns: lastLocal.turns,
      quota: lastQuota,
      quotaSnapshots: quotaStore.loadAll()
    };
  }

  function start() {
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

  function dispose() {
    if (quotaTimer) {
      clearInterval(quotaTimer);
      quotaTimer = null;
    }
    if (watchers) {
      watchers.dispose();
      watchers = null;
    }
    turnTimestampStore.dispose();
  }

  return {
    start,
    refreshLocal,
    refreshQuota,
    getSnapshot,
    getQuota: () => lastQuota,
    dispose
  };
}

module.exports = { createTelemetryCollector };
