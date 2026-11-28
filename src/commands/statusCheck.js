const vscode = require('vscode');
const { getSettings } = require('../config/settings');

const id = 'antigravityTelemetryExporter.statusCheck';

/**
 * Starter command verifying extension activation and configuration access.
 *
 * @param {{ logger: ReturnType<import('../utils/logger').createLogger> }} deps
 */
function execute({ logger }) {
  const settings = getSettings();
  const status = settings.enabled ? 'ready' : 'disabled';
  logger.info(`Status check executed (${status}).`);
  vscode.window.showInformationMessage(`Antigravity Telemetry Exporter is ${status}.`);
}

module.exports = { id, execute };
