/**
 * JSON serializer for the 2-file BigQuery / Gemini Web export bundle:
 * - turns.json
 * - sessions.json
 */

const SCHEMA_VERSION = 1;

/**
 * Formats a normalized telemetry snapshot into the 2-file JSON bundle.
 *
 * @param {{ collectedAtUtc?: string, turns?: any[], sessions?: any[] }} snapshot
 * @param {{ includeTitles?: boolean }} [options]
 * @returns {Array<{ filename: string, content: string, rowCount: number }>}
 */
function formatJsonBundle(snapshot, options = {}) {
  const includeTitles = options.includeTitles !== false;
  const exportedAtUtc = snapshot.collectedAtUtc || new Date().toISOString();
  const turns = snapshot.turns || [];
  const sessions = (snapshot.sessions || []).map((s) => {
    const { workspacePaths: _omitted, ...rest } = s;
    return includeTitles ? rest : { ...rest, title: '' };
  });

  return [
    {
      filename: 'turns.json',
      rowCount: turns.length,
      content: `${JSON.stringify({ schemaVersion: SCHEMA_VERSION, exportedAtUtc, count: turns.length, turns }, null, 2)}\n`
    },
    {
      filename: 'sessions.json',
      rowCount: sessions.length,
      content: `${JSON.stringify({ schemaVersion: SCHEMA_VERSION, exportedAtUtc, count: sessions.length, sessions }, null, 2)}\n`
    }
  ];
}

module.exports = {
  SCHEMA_VERSION,
  formatJsonBundle
};
