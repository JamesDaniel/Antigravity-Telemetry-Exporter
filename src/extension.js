const { createLogger } = require('./utils/logger');
const { getSettings } = require('./config/settings');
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
    onUpdate: (snapshot) => statusBar.update(snapshot)
  });
  activeCollector = collector;

  context.subscriptions.push(logger, statusBar, collector);
  registerCommands(context, { logger, collector });

  collector.start();
  statusBar.update(collector.getSnapshot());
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
        includeTitles: options && options.includeTitles !== undefined ? options.includeTitles : settings.includeTitles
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
