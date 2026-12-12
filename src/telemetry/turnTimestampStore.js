const fs = require('fs');
const path = require('path');

/**
 * Persists exact UTC wall-clock timestamps (`observedAtUtc`) for live-observed turns
 * so exported turns can be aligned with hourly BigQuery billing windows.
 *
 * Uses atomic `.tmp` -> `renameSync` writes in `globalStorageDir`.
 */
function createTurnTimestampStore(storageDir, options = {}) {
  const filePath = path.join(storageDir, 'turn-timestamps.json');
  const debounceMs = typeof options.debounceMs === 'number' ? options.debounceMs : 2000;

  /** @type {Map<string, string>} */
  const timestamps = new Map();
  let loaded = false;
  let dirty = false;
  let timer = null;

  function load() {
    loaded = true;
    try {
      if (!fs.existsSync(filePath)) return;
      const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (raw && typeof raw === 'object') {
        for (const [key, value] of Object.entries(raw)) {
          if (typeof value === 'string') timestamps.set(key, value);
        }
      }
    } catch {
      // Ignore corrupt cache file; will be overwritten cleanly on next flush
    }
  }

  function ensureLoaded() {
    if (!loaded) load();
  }

  function flush() {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (!dirty) return;
    ensureLoaded();
    try {
      fs.mkdirSync(storageDir, { recursive: true });
      const tmpPath = `${filePath}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(Object.fromEntries(timestamps)), 'utf8');
      fs.renameSync(tmpPath, filePath);
      dirty = false;
    } catch {
      // Keep dirty=true so a subsequent flush can retry
    }
  }

  function scheduleFlush() {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      flush();
    }, debounceMs);
  }

  /**
   * Records a live observation timestamp for a turn if not already recorded.
   *
   * @param {string} conversationId
   * @param {number} turnIdx
   * @param {string} [nowIso]
   */
  function recordLiveTurn(conversationId, turnIdx, nowIso = new Date().toISOString()) {
    ensureLoaded();
    const key = `${conversationId}:${turnIdx}`;
    if (!timestamps.has(key)) {
      timestamps.set(key, nowIso);
      dirty = true;
      scheduleFlush();
    }
    return timestamps.get(key);
  }

  /**
   * Resolves a turn's timestamp, preferring live-recorded UTC timestamps over fallback mtime.
   *
   * @param {string} conversationId
   * @param {number} turnIdx
   * @param {string} fallbackIso
   */
  function resolveTurnTimestamp(conversationId, turnIdx, fallbackIso) {
    ensureLoaded();
    const key = `${conversationId}:${turnIdx}`;
    const recorded = timestamps.get(key);
    if (recorded) {
      return { observedAtUtc: recorded, timestampSource: 'live' };
    }
    return { observedAtUtc: fallbackIso, timestampSource: 'session_mtime' };
  }

  if (!options.lazy) {
    load();
  }

  return {
    filePath,
    recordLiveTurn,
    resolveTurnTimestamp,
    flush,
    size: () => {
      ensureLoaded();
      return timestamps.size;
    },
    dispose() {
      flush();
    }
  };
}

module.exports = { createTurnTimestampStore };
