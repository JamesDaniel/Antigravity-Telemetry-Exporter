const os = require('os');
const path = require('path');
const vscode = require('vscode');
const { getSettings } = require('../config/settings');
const { DATE_RANGE_PRESETS, getTopLevelConversations, resolveDateBounds } = require('../exporters/filter');

const id = 'antigravityTelemetryExporter.exportTelemetry';

function formatShortDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
}

/**
 * Exports the 2-file telemetry bundle (`turns`, `sessions`) in CSV or JSON,
 * with interactive scope (all conversations by date range, or a single chat window + its subagents).
 *
 * @param {{ logger: any, collector: any }} deps
 * @param {{
 *   format?: 'csv' | 'json',
 *   targetDir?: string,
 *   scope?: 'all' | 'conversation',
 *   dateRange?: string,
 *   sinceUtc?: string,
 *   untilUtc?: string,
 *   conversationId?: string
 * }} [argOptions]
 */
async function execute({ logger, collector }, argOptions = {}) {
  const settings = getSettings();

  const isProgrammatic = Boolean(
    argOptions &&
    (argOptions.format !== undefined ||
      argOptions.targetDir !== undefined ||
      argOptions.scope !== undefined ||
      argOptions.dateRange !== undefined ||
      argOptions.sinceUtc !== undefined ||
      argOptions.untilUtc !== undefined ||
      argOptions.conversationId !== undefined ||
      (Array.isArray(argOptions.conversationIds) && argOptions.conversationIds.length > 0))
  );

  let scope = argOptions.scope || (argOptions.conversationId ? 'conversation' : undefined);
  let dateRange = argOptions.dateRange;
  let conversationId = argOptions.conversationId;
  const conversationIds = Array.isArray(argOptions.conversationIds)
    ? argOptions.conversationIds.filter(Boolean)
    : undefined;

  if (!scope && !isProgrammatic) {
    const pickedScope = await vscode.window.showQuickPick(
      [
        {
          label: 'All Conversations (by Date Range)',
          description: 'Filter by Today, Last 24h, Last 7d, Last 30d, or All time',
          value: 'all'
        },
        {
          label: 'Single Chat Window (+ Subagents)',
          description: 'Export one conversation and all subagents it spawned',
          value: 'conversation'
        }
      ],
      { placeHolder: 'Select what telemetry to export' }
    );
    if (!pickedScope) return null;
    scope = pickedScope.value;
  }

  if (scope === 'conversation' && !conversationId) {
    collector.refreshLocal(true);
    const topLevel = getTopLevelConversations(collector.getSnapshot().sessions);
    if (topLevel.length === 0) {
      vscode.window.showInformationMessage('No Antigravity conversations are indexed yet.');
      return null;
    }

    const pickedConv = await vscode.window.showQuickPick(
      topLevel.map((s) => {
        const subText = s.subagentCount > 0 ? ` · ${s.subagentCount} subagent${s.subagentCount === 1 ? '' : 's'}` : '';
        const wsText = s.workspace ? `${s.workspace} · ` : '';
        return {
          label: s.title || s.conversationId,
          description: `${wsText}${formatShortDate(s.lastModifiedUtc)} · ${s.calls} turns${subText}`,
          detail: s.conversationId,
          value: s.conversationId
        };
      }),
      { placeHolder: 'Select a chat window to export (most recent first)' }
    );
    if (!pickedConv) return null;
    conversationId = pickedConv.value;
  }

  if (scope === 'all' && !dateRange && !argOptions.sinceUtc && !argOptions.untilUtc) {
    const pickedRange = await vscode.window.showQuickPick(DATE_RANGE_PRESETS, {
      placeHolder: 'Select date range to export'
    });
    if (!pickedRange) return null;
    dateRange = pickedRange.value;
  }

  let format = argOptions.format;
  if (!format) {
    const csvOpt = { label: 'CSV (2 files: turns.csv, sessions.csv)', value: 'csv' };
    const jsonOpt = { label: 'JSON (2 files: turns.json, sessions.json)', value: 'json' };
    const formatItems = settings.exportFormat === 'json' ? [jsonOpt, csvOpt] : [csvOpt, jsonOpt];
    const picked = await vscode.window.showQuickPick(
      formatItems,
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

  const hasTargetConversations = Boolean(conversationId || (conversationIds && conversationIds.length > 0));
  const scanOptions = {};
  if (!hasTargetConversations && (argOptions.sinceUtc || (dateRange && String(dateRange).toLowerCase() !== 'all'))) {
    const { startMs } = resolveDateBounds({
      dateRange,
      sinceUtc: argOptions.sinceUtc,
      untilUtc: argOptions.untilUtc
    });
    if (startMs !== null) {
      scanOptions.minMtimeMs = startMs - 60 * 60 * 1000;
    }
  }
  collector.refreshLocal(true, scanOptions);
  const snapshot = collector.getSnapshot();

  const { exportTelemetryBundle } = require('../exporters');
  const result = exportTelemetryBundle(snapshot, {
    format,
    targetDir,
    includeTitles: settings.includeTitles,
    dateRange: dateRange || 'all',
    sinceUtc: argOptions.sinceUtc,
    untilUtc: argOptions.untilUtc,
    conversationId,
    conversationIds
  });

  const summary = result.written.map((w) => `${w.filename} (${w.rowCount} rows)`).join(', ');
  logger.info(`Exported ${result.format.toUpperCase()} bundle to ${path.resolve(targetDir)}: ${summary}`);
  vscode.window.showInformationMessage(`Exported Antigravity telemetry (${result.format.toUpperCase()}): ${summary}`);
  return result;
}

module.exports = { id, execute };
