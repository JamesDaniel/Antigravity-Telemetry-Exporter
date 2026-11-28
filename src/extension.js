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

  if (vscode.workspace && typeof vscode.workspace.onDidChangeConfiguration === 'function') {
    context.subscriptions.push(
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e && typeof e.affectsConfiguration === 'function' && !e.affectsConfiguration(CONFIG_SECTION)) {
          return;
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
      collector.refreshLocal(false);
      await collector.refreshQuota();
      return collector.getSnapshot();
    },
    exportNow: (options) => {
      const settings = getSettings();
      return exportTelemetryBundle(collector.getSnapshot(), {
        format: (options && options.format) || settings.exportFormat,
        targetDir: (options && options.targetDir) || settings.exportDirectory,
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
