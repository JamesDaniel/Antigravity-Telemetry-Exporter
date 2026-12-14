const path = require('path');
const vscode = require('vscode');
const { createLogger } = require('./utils/logger');
const { CONFIG_SECTION, getSettings } = require('./config/settings');
const { createTelemetryCollector } = require('./telemetry/collector');
const { createStatusBar } = require('./ui/statusBar');
const { registerCommands } = require('./commands');

let activeCollector = null;
let startupTimer = null;

/**
 * Extension activation entry point (thin composition root).
 * Returns a programmatic API for external extensions/scripts.
 *
 * @param {object} context
 */
function activate(context) {
  if (startupTimer) {
    clearTimeout(startupTimer);
    startupTimer = null;
  }
  const logger = createLogger('Antigravity Telemetry Exporter');
  const statusBar = createStatusBar();
  const storageDir = context && context.globalStorageUri ? context.globalStorageUri.fsPath : undefined;
  let dashboard = null;

  const collector = createTelemetryCollector({
    storageDir,
    getSettings,
    logger,
    onUpdate: (snapshot) => {
      if (getSettings().enabled) statusBar.update(snapshot);
      else statusBar.hide();
      if (dashboard) dashboard.update(snapshot);
    }
  });
  activeCollector = collector;

  function getExportScanOptions(options = {}) {
    if (options.conversationId || (Array.isArray(options.conversationIds) && options.conversationIds.length > 0)) {
      return {};
    }
    if (options.sinceUtc || (options.dateRange && String(options.dateRange).toLowerCase() !== 'all')) {
      const { resolveDateBounds } = require('./exporters/filter');
      const { startMs } = resolveDateBounds(options);
      if (startMs !== null) {
        return { minMtimeMs: startMs - 60 * 60 * 1000 };
      }
    }
    return {};
  }

  function runExport(options = {}) {
    const { exportTelemetryBundle } = require('./exporters');
    const settings = getSettings();
    const targetDir = options.targetDir || settings.exportDirectory;
    if (!targetDir) {
      throw new Error('Export target directory is required.');
    }
    collector.refreshLocal(Boolean(settings.enabled), getExportScanOptions(options));
    return exportTelemetryBundle(collector.getSnapshot(), {
      format: options.format || settings.exportFormat,
      targetDir,
      includeTitles: options.includeTitles !== undefined ? options.includeTitles : settings.includeTitles,
      dateRange: options.dateRange,
      sinceUtc: options.sinceUtc,
      untilUtc: options.untilUtc,
      conversationId: options.conversationId,
      conversationIds: options.conversationIds
    });
  }

  let lastRuntimeSig = '';
  function getRuntimeSig(settings) {
    return [
      Boolean(settings.enabled),
      settings.dataSource || 'auto'
    ].join('\0');
  }

  function applyRuntimeConfig(force = false) {
    if (startupTimer) {
      clearTimeout(startupTimer);
      startupTimer = null;
    }
    const settings = getSettings();
    const nextSig = getRuntimeSig(settings);
    if (!force && nextSig === lastRuntimeSig) return;
    lastRuntimeSig = nextSig;

    const wasFull = collector.hasFullHistory();
    collector.restart();
    if (wasFull && dashboard && settings.enabled) {
      collector.ensureHistoryLoaded();
    }
    if (!settings.enabled) {
      statusBar.hide();
    }
    if (dashboard) {
      dashboard.update(collector.getSnapshot());
    }
  }

  const version = (context && context.extension && context.extension.packageJSON && context.extension.packageJSON.version) || '';
  function ensureDashboard() {
    if (dashboard) return dashboard;
    const { createDashboardPanel } = require('./ui/dashboardPanel');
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
        applyRuntimeConfig();
      },
      onExport: (options) => {
        const result = runExport(options);
        const summary = result.written.map((w) => `${w.filename} (${w.rowCount} rows)`).join(', ');
        logger.info(`Exported ${result.format.toUpperCase()} bundle to ${path.resolve(result.targetDir)}: ${summary}`);
        return result;
      }
    });
    context.subscriptions.push(dashboard);
    return dashboard;
  }

  const dashboardProxy = {
    show: () => ensureDashboard().show(),
    update: (snapshot) => {
      if (dashboard) dashboard.update(snapshot);
    },
    dispose: () => {
      if (dashboard) {
        dashboard.dispose();
        dashboard = null;
      }
    }
  };

  context.subscriptions.push(logger, statusBar, collector);
  registerCommands(context, { logger, collector, dashboard: dashboardProxy });

  const RUNTIME_CONFIG_KEYS = [
    `${CONFIG_SECTION}.enabled`,
    `${CONFIG_SECTION}.dataSource`
  ];

  if (vscode.workspace && typeof vscode.workspace.onDidChangeConfiguration === 'function') {
    context.subscriptions.push(
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e && typeof e.affectsConfiguration === 'function') {
          if (!e.affectsConfiguration(CONFIG_SECTION)) return;
          if (!RUNTIME_CONFIG_KEYS.some((k) => e.affectsConfiguration(k))) return;
        }
        applyRuntimeConfig();
      })
    );
  }

  const initialSettings = getSettings();
  lastRuntimeSig = getRuntimeSig(initialSettings);
  if (initialSettings.enabled) {
    statusBar.update(collector.getSnapshot());
  }
  startupTimer = setTimeout(() => {
    startupTimer = null;
    try {
      collector.start();
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      logger.error(msg);
      if (vscode.window && typeof vscode.window.showErrorMessage === 'function') {
        vscode.window.showErrorMessage(msg);
      }
    }
  }, 0);
  if (typeof startupTimer.unref === 'function') startupTimer.unref();
  context.subscriptions.push({
    dispose: () => {
      if (startupTimer) {
        clearTimeout(startupTimer);
        startupTimer = null;
      }
    }
  });
  logger.info('Extension activated.');

  return {
    getSnapshot: () => collector.getSnapshot(),
    refresh: () => {
      collector.refreshLocal(true);
      return collector.getSnapshot();
    },
    exportNow: (options) => runExport(options)
  };
}

/**
 * Extension deactivation hook.
 */
function deactivate() {
  if (startupTimer) {
    clearTimeout(startupTimer);
    startupTimer = null;
  }
  if (activeCollector) {
    activeCollector.dispose();
    activeCollector = null;
  }
}

module.exports = { activate, deactivate };
