const vscode = require('vscode');
const { getSettings } = require('../config/settings');

const id = 'antigravityTelemetryExporter.statusCheck';

/**
 * Reports extension status, discovered Antigravity roots, indexed counts, and quota state.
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

  const snap = collector ? collector.getSnapshot() : { roots: [], sessions: [], turns: [], quota: { isLive: false } };
  const rootsLabel = snap.roots.length > 0 ? snap.roots.map((r) => r.id).join('+') : 'none';
  const quotaLabel = snap.quota && snap.quota.isLive ? 'live' : 'offline';
  const msg = `Antigravity Telemetry Exporter is ready (roots: ${rootsLabel}, sessions: ${snap.sessions.length}, turns: ${snap.turns.length}, quota: ${quotaLabel}).`;
  logger.info(msg);
  vscode.window.showInformationMessage(msg);
}

module.exports = { id, execute };
