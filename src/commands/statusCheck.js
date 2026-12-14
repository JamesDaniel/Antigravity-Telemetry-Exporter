const vscode = require('vscode');
const { getSettings } = require('../config/settings');

const id = 'antigravityTelemetryExporter.statusCheck';

/**
 * Reports extension status, discovered Antigravity roots, and indexed counts.
 *
 * @param {{ logger: any, collector?: any }} deps
 */
function execute({ logger, collector }) {
  const settings = getSettings();
  if (!settings.enabled) {
    logger.info('Status check executed (disabled).');
    vscode.window.showInformationMessage('Antigravity Telemetry Exporter is disabled.');
    return;
  }

  if (collector && typeof collector.ensureRecentLoaded === 'function') {
    collector.ensureRecentLoaded();
  }
  const snap = collector ? collector.getSnapshot() : { roots: [], sessions: [], turns: [] };
  const rootsLabel = snap.roots.length > 0 ? snap.roots.map((r) => r.id).join('+') : 'none';
  const scopeLabel = snap.hasFullHistory ? '' : ', recent only';
  const msg = `Antigravity Telemetry Exporter is ready (roots: ${rootsLabel}, sessions: ${snap.sessions.length}, turns: ${snap.turns.length}${scopeLabel}).`;
  logger.info(msg);
  vscode.window.showInformationMessage(msg);
}

module.exports = { id, execute };
