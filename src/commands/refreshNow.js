const vscode = require('vscode');

const id = 'antigravityTelemetryExporter.refreshNow';

/**
 * Triggers an immediate refresh of local SQLite telemetry.
 *
 * @param {{ logger: any, collector: any }} deps
 */
function execute({ logger, collector }) {
  collector.refreshLocal(true);
  const snap = collector.getSnapshot();
  const msg = `Telemetry refreshed: ${snap.sessions.length} sessions, ${snap.turns.length} turns.`;
  logger.info(msg);
  vscode.window.showInformationMessage(msg);
  return snap;
}

module.exports = { id, execute };
