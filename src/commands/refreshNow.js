const vscode = require('vscode');

const id = 'antigravityTelemetryExporter.refreshNow';

/**
 * Triggers an immediate refresh of local SQLite telemetry and live Language Server quota.
 *
 * @param {{ logger: any, collector: any }} deps
 */
async function execute({ logger, collector }) {
  collector.refreshLocal(false);
  await collector.refreshQuota();
  const snap = collector.getSnapshot();
  const msg = `Telemetry refreshed: ${snap.sessions.length} sessions, ${snap.turns.length} turns.`;
  logger.info(msg);
  vscode.window.showInformationMessage(msg);
  return snap;
}

module.exports = { id, execute };
