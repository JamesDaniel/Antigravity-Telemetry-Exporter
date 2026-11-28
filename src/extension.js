const vscode = require('vscode');
const { createLogger } = require('./utils/logger');
const { CONFIG_SECTION, getSettings } = require('./config/settings');
const { createTelemetryCollector } = require('./telemetry/collector');
const { exportTelemetryBundle } = require('./exporters');
const { createStatusBar } = require('./ui/statusBar');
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

  const collector = createTelemetryCollector({
    storageDir,
    globalState: context && context.globalState,
    getSettings,
    logger,
    onUpdate: (snapshot) => {
      if (getSettings().enabled) statusBar.update(snapshot);
      else statusBar.hide();
    }
  });
  activeCollector = collector;

  context.subscriptions.push(logger, statusBar, collector);
  registerCommands(context, { logger, collector });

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
    exportNow: (options) => {
      const settings = getSettings();
      const targetDir = (options && options.targetDir) || settings.exportDirectory;
      if (!targetDir) {
        throw new Error('Export target directory is required.');
      }
      return exportTelemetryBundle(collector.getSnapshot(), {
        format: (options && options.format) || settings.exportFormat,
        targetDir,
        includeTitles: options && options.includeTitles !== undefined ? options.includeTitles : settings.includeTitles,
        dateRange: options && options.dateRange,
        sinceUtc: options && options.sinceUtc,
        untilUtc: options && options.untilUtc,
        conversationId: options && options.conversationId
      });
    }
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
