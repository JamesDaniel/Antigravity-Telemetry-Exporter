const path = require('path');
const vscode = require('vscode');
const { createLogger } = require('./utils/logger');
const { CONFIG_SECTION, getSettings } = require('./config/settings');
const { createTelemetryCollector } = require('./telemetry/collector');
const { exportTelemetryBundle } = require('./exporters');
const { createStatusBar } = require('./ui/statusBar');
const { createDashboardPanel } = require('./ui/dashboardPanel');
const { registerCommands } = require('./commands');

let activeCollector = null;

/**
 * Extension activation entry point (thin composition root).
 * Returns a programmatic API for external extensions/scripts.
 *
 * @param {object} context
 */
function activate(context) {
  const logger = createLogger('Antigravity Telemetry Exporter');
  const statusBar = createStatusBar();
  const storageDir = context && context.globalStorageUri ? context.globalStorageUri.fsPath : undefined;
  let dashboard = null;

  const collector = createTelemetryCollector({
    storageDir,
    globalState: context && context.globalState,
    getSettings,
    logger,
    onUpdate: (snapshot) => {
      if (getSettings().enabled) statusBar.update(snapshot);
      else statusBar.hide();
      if (dashboard) dashboard.update(snapshot);
    }
  });
  activeCollector = collector;

  function runExport(options = {}) {
    const settings = getSettings();
    const targetDir = options.targetDir || settings.exportDirectory;
    if (!targetDir) {
      throw new Error('Export target directory is required.');
    }
    return exportTelemetryBundle(collector.getSnapshot(), {
      format: options.format || settings.exportFormat,
      targetDir,
      includeTitles: options.includeTitles !== undefined ? options.includeTitles : settings.includeTitles,
      dateRange: options.dateRange,
      sinceUtc: options.sinceUtc,
      untilUtc: options.untilUtc,
      conversationId: options.conversationId
    });
  }

  const version = (context && context.extension && context.extension.packageJSON && context.extension.packageJSON.version) || '';
  dashboard = createDashboardPanel({
    extensionUri: context && context.extensionUri,
    globalState: context && context.globalState,
    version,
    collector,
    getSettings,
    logger,
    setDataSource: async (nextSource) => {
      const cfg = vscode.workspace && typeof vscode.workspace.getConfiguration === 'function'
        ? vscode.workspace.getConfiguration(CONFIG_SECTION)
        : null;
      if (cfg && typeof cfg.update === 'function') {
        await cfg.update(
          'dataSource',
          nextSource,
          vscode.ConfigurationTarget ? vscode.ConfigurationTarget.Global : true
        );
      }
      collector.restart();
    },
    onExport: (options) => {
      const result = runExport(options);
      const summary = result.written.map((w) => `${w.filename} (${w.rowCount} rows)`).join(', ');
      logger.info(`Exported ${result.format.toUpperCase()} bundle to ${path.resolve(result.targetDir)}: ${summary}`);
      return result;
    }
  });

  context.subscriptions.push(logger, statusBar, dashboard, collector);
  registerCommands(context, { logger, collector, dashboard });

  const RUNTIME_CONFIG_KEYS = [
    `${CONFIG_SECTION}.enabled`,
    `${CONFIG_SECTION}.dataSource`,
    `${CONFIG_SECTION}.sqlitePath`,
    `${CONFIG_SECTION}.enableQuotaPolling`,
    `${CONFIG_SECTION}.quotaRefreshIntervalSeconds`
  ];

  if (vscode.workspace && typeof vscode.workspace.onDidChangeConfiguration === 'function') {
    context.subscriptions.push(
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e && typeof e.affectsConfiguration === 'function') {
          if (!e.affectsConfiguration(CONFIG_SECTION)) return;
          if (!RUNTIME_CONFIG_KEYS.some((k) => e.affectsConfiguration(k))) return;
        }
        collector.restart();
        if (!getSettings().enabled) {
          statusBar.hide();
        }
        dashboard.update(collector.getSnapshot());
      })
    );
  }

  collector.start();
  if (getSettings().enabled) {
    statusBar.update(collector.getSnapshot());
  }
  logger.info('Extension activated.');

  return {
    getSnapshot: () => collector.getSnapshot(),
    getQuota: () => collector.getQuota(),
    refresh: async () => {
      collector.refreshLocal(true);
      await collector.refreshQuota();
      return collector.getSnapshot();
    },
    exportNow: (options) => runExport(options)
  };
}

/**
 * Extension deactivation hook.
 */
function deactivate() {
  if (activeCollector) {
    activeCollector.dispose();
    activeCollector = null;
  }
}

module.exports = { activate, deactivate };
