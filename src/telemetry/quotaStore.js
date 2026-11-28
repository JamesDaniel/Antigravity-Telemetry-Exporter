const fs = require('fs');
const path = require('path');

/**
 * Append-only JSONL store for real-time quota snapshots in `globalStorageDir`.
 * Only appends a bucket row when `remainingPct` or `resetTimeUtc` changes.
 */
function createQuotaStore(storageDir) {
  const filePath = path.join(storageDir, 'quota-snapshots.jsonl');
  /** @type {Map<string, string>} */
  const lastSignatureByKey = new Map();
  /** @type {Array<any>} */
  let cachedRows = [];

  function loadAll() {
    if (!fs.existsSync(filePath)) {
      cachedRows = [];
      return [];
    }
    const rows = [];
    try {
      const content = fs.readFileSync(filePath, 'utf8');
      for (const line of content.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const parsed = JSON.parse(trimmed);
          rows.push(parsed);
          const key = `${parsed.pool}:${parsed.window}`;
          lastSignatureByKey.set(key, `${parsed.remainingPct}:${parsed.resetTimeUtc || ''}`);
        } catch {
          // Skip malformed lines
        }
      }
    } catch {
      return [];
    }
    cachedRows = rows;
    return rows.slice();
  }

  // Seed deduplication state and in-memory cache from existing log
  loadAll();

  /**
   * Appends any changed quota buckets to `quota-snapshots.jsonl`.
   *
   * @param {Array<{ capturedAtUtc: string, pool: string, window: string, remainingPct: number, resetTimeUtc: string }>} buckets
   * @returns {number} number of newly appended rows
   */
  function recordBuckets(buckets) {
    if (!Array.isArray(buckets) || buckets.length === 0) return 0;
    const toAppend = [];
    for (const b of buckets) {
      const key = `${b.pool}:${b.window}`;
      const sig = `${b.remainingPct}:${b.resetTimeUtc || ''}`;
      if (lastSignatureByKey.get(key) === sig) continue;
      lastSignatureByKey.set(key, sig);
      cachedRows.push(b);
      toAppend.push(JSON.stringify(b));
    }

    if (toAppend.length === 0) return 0;

    fs.mkdirSync(storageDir, { recursive: true });
    fs.appendFileSync(filePath, `${toAppend.join('\n')}\n`, 'utf8');
    return toAppend.length;
  }

  return {
    filePath,
    recordBuckets,
    loadAll,
    getCached: () => cachedRows.slice()
  };
}

module.exports = { createQuotaStore };
