const vscode = require('vscode');

const CONFIG_SECTION = 'antigravityTelemetryExporter';

/**
 * Reads extension workspace configuration with explicit defaults.
 */
function getSettings() {
  const cfg = vscode.workspace.getConfiguration(CONFIG_SECTION);
  return {
    enabled: cfg.get('enabled', true),
    dataSource: cfg.get('dataSource', 'auto'),
    exportFormat: cfg.get('exportFormat', 'csv'),
    exportDirectory: cfg.get('exportDirectory', ''),
    includeTitles: cfg.get('includeTitles', true),
    enableQuotaPolling: cfg.get('enableQuotaPolling', true),
    quotaRefreshIntervalSeconds: cfg.get('quotaRefreshIntervalSeconds', 60),
    sqlitePath: cfg.get('sqlitePath', '')
  };
}

module.exports = {
  CONFIG_SECTION,
  getSettings
};
