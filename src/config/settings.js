const vscode = require('vscode');

const CONFIG_SECTION = 'antigravityTelemetryExporter';

/**
 * Reads extension workspace configuration with explicit defaults.
 * Add new settings here as features are introduced.
 */
function getSettings() {
  const cfg = vscode.workspace.getConfiguration(CONFIG_SECTION);
  return {
    enabled: cfg.get('enabled', true)
  };
}

module.exports = {
  CONFIG_SECTION,
  getSettings
};
