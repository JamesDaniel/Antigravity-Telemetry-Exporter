const os = require('os');
const path = require('path');
const vscode = require('vscode');
const { getSettings } = require('../config/settings');
const { exportTelemetryBundle } = require('../exporters');

const id = 'antigravityTelemetryExporter.exportTelemetry';

/**
 * Exports the 3-file telemetry bundle (`turns`, `sessions`, `quota_snapshots`) in CSV or JSON.
 *
 * @param {{ logger: any, collector: any }} deps
 * @param {{ format?: 'csv' | 'json', targetDir?: string }} [argOptions]
 */
async function execute({ logger, collector }, argOptions = {}) {
  const settings = getSettings();
  collector.refreshLocal(false);
  const snapshot = collector.getSnapshot();

  let format = argOptions.format;
  if (!format) {
    const picked = await vscode.window.showQuickPick(
      [
        { label: 'CSV (3 files: turns.csv, sessions.csv, quota_snapshots.csv)', value: 'csv' },
        { label: 'JSON (3 files: turns.json, sessions.json, quota_snapshots.json)', value: 'json' }
      ],
      { placeHolder: `Select export format (default: ${settings.exportFormat.toUpperCase()})` }
    );
    if (!picked) return null;
    format = picked.value;
  }

  let targetDir = argOptions.targetDir || settings.exportDirectory;
  if (!targetDir) {
    const folders = await vscode.window.showOpenDialog({
      canSelectFiles: false,
      canSelectFolders: true,
      canSelectMany: false,
      openLabel: 'Export Telemetry Here',
      defaultUri: vscode.Uri ? vscode.Uri.file(os.homedir()) : undefined
    });
    if (!folders || folders.length === 0) return null;
    targetDir = folders[0].fsPath;
  }

  const result = exportTelemetryBundle(snapshot, {
    format,
    targetDir,
    includeTitles: settings.includeTitles
  });

  const summary = result.written.map((w) => `${w.filename} (${w.rowCount} rows)`).join(', ');
  logger.info(`Exported ${result.format.toUpperCase()} bundle to ${path.resolve(targetDir)}: ${summary}`);
  vscode.window.showInformationMessage(`Exported Antigravity telemetry (${result.format.toUpperCase()}): ${summary}`);
  return result;
}

module.exports = { id, execute };
