const fs = require('fs');

const CONV_DB_RE = /\.db(-wal|-journal)?$/;
const SUMMARIES_DB_RE = /^conversation_summaries\.db(-wal|-journal)?$/;

/**
 * Watches Antigravity `conversations/` and root directories for live DB/WAL writes,
 * ignoring `-shm` shared-memory index touches (which read-only SQLite opens trigger)
 * and coalescing events per root after a debounce window.
 *
 * Adapted from Antigravity-Telemetry (MIT).
 *
 * @param {Array<{ id: string, rootDir: string, convDir: string }>} roots
 * @param {{
 *   onChange: (event: { kind: 'conversation' | 'summaries', rootId: string, filename: string }) => void,
 *   convDebounceMs?: number,
 *   summaryDebounceMs?: number
 * }} options
 */
function createTelemetryWatchers(roots, options) {
  const convDebounceMs = typeof options.convDebounceMs === 'number' ? options.convDebounceMs : 800;
  const summaryDebounceMs = typeof options.summaryDebounceMs === 'number' ? options.summaryDebounceMs : 1000;
  const watchers = [];
  const timers = new Map();
  const pendingFiles = new Map();

  function trigger(key, delayMs, payload) {
    let fileSet = pendingFiles.get(key);
    if (!fileSet) {
      fileSet = new Set();
      pendingFiles.set(key, fileSet);
    }
    if (payload && payload.filename) {
      fileSet.add(payload.filename);
    }
    if (timers.has(key)) clearTimeout(timers.get(key));
    const t = setTimeout(() => {
      timers.delete(key);
      const filenames = Array.from(pendingFiles.get(key) || []);
      pendingFiles.delete(key);
      options.onChange({
        ...payload,
        filenames
      });
    }, delayMs);
    timers.set(key, t);
  }

  for (const root of roots) {
    if (root.convDir && fs.existsSync(root.convDir)) {
      try {
        const w = fs.watch(root.convDir, (_eventType, filename) => {
          if (!filename || !CONV_DB_RE.test(filename)) return;
          trigger(`conv:${root.id}`, convDebounceMs, {
            kind: 'conversation',
            rootId: root.id,
            filename
          });
        });
        watchers.push(w);
      } catch {
        // Ignore watch errors on unsupported filesystems
      }
    }

    if (root.rootDir && fs.existsSync(root.rootDir)) {
      try {
        const w = fs.watch(root.rootDir, (_eventType, filename) => {
          if (!filename || !SUMMARIES_DB_RE.test(filename)) return;
          trigger(`sum:${root.id}`, summaryDebounceMs, {
            kind: 'summaries',
            rootId: root.id,
            filename
          });
        });
        watchers.push(w);
      } catch {
        // Ignore watch errors
      }
    }
  }

  return {
    count: watchers.length,
    dispose() {
      for (const t of timers.values()) clearTimeout(t);
      timers.clear();
      pendingFiles.clear();
      for (const w of watchers) {
        try {
          w.close();
        } catch {
          // Ignore close errors
        }
      }
      watchers.length = 0;
    }
  };
}

module.exports = { createTelemetryWatchers };
