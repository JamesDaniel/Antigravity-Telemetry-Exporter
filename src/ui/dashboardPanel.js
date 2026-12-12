const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vscode = require('vscode');
const { getTopLevelConversations } = require('../exporters/filter');
const {
  DEFAULT_PRICING_CONFIG,
  aggregateUsageForConversations,
  normalizePriceEntry
} = require('../telemetry/billingCost');
const { fetchRemotePricing, fetchRemoteFxRates } = require('../telemetry/remotePricing');

const WEBVIEW_DIR = path.join(__dirname, 'webview');
const HTML_TEMPLATE_PATH = path.join(WEBVIEW_DIR, 'dashboard.html');
const ALLOWED_DATA_SOURCES = new Set(['auto', 'ide', 'cli', 'all']);
const MODEL_PRICING_KEY = 'modelPricingConfig';

function escapeAttr(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function joinUri(baseUri, ...segments) {
  if (!baseUri) return null;
  if (vscode.Uri && typeof vscode.Uri.joinPath === 'function') {
    return vscode.Uri.joinPath(baseUri, ...segments);
  }
  const basePath = baseUri.fsPath || '';
  return vscode.Uri && typeof vscode.Uri.file === 'function'
    ? vscode.Uri.file(path.join(basePath, ...segments))
    : null;
}

function sanitizePricingConfig(raw) {
  const currency = (raw && typeof raw.currency === 'string' && raw.currency.trim()) || DEFAULT_PRICING_CONFIG.currency;
  const models = {};
  const srcModels = (raw && raw.models && typeof raw.models === 'object') ? raw.models : {};
  for (const [k, v] of Object.entries(srcModels)) {
    const key = String(k).trim().toLowerCase();
    if (!key) continue;
    if (v === null) {
      models[key] = null;
      continue;
    }
    const clean = normalizePriceEntry(v);
    if (clean) models[key] = clean;
  }
  const result = { currency, models };
  if (raw && typeof raw.sourceName === 'string' && raw.sourceName) {
    result.sourceName = raw.sourceName;
  }
  if (raw && typeof raw.sourceUrl === 'string' && /^https:\/\//i.test(raw.sourceUrl)) {
    result.sourceUrl = raw.sourceUrl;
  }
  if (raw && typeof raw.sourceCurrency === 'string' && /^[A-Z]{3}$/.test(raw.sourceCurrency)) {
    result.sourceCurrency = raw.sourceCurrency;
  }
  if (raw && raw.fxRates && typeof raw.fxRates === 'object' && raw.fxRates.rates) {
    const eur = Number(raw.fxRates.rates.EUR);
    const gbp = Number(raw.fxRates.rates.GBP);
    if (Number.isFinite(eur) && eur > 0 && Number.isFinite(gbp) && gbp > 0) {
      result.fxRates = {
        base: 'USD',
        date: String(raw.fxRates.date || ''),
        sourceName: String(raw.fxRates.sourceName || 'ECB (Frankfurter)'),
        sourceUrl: /^https:\/\//i.test(String(raw.fxRates.sourceUrl || '')) ? String(raw.fxRates.sourceUrl) : '',
        rates: { USD: 1, EUR: eur, GBP: gbp }
      };
    }
  }
  return result;
}

/**
 * Builds a compact, webview-safe payload from a collector snapshot, settings, and model pricing config.
 *
 * @param {object} snapshot
 * @param {object} settings
 * @param {object} [pricingConfig]
 */
function buildDashboardPayload(snapshot = {}, settings = {}, pricingConfig = null) {
  const sessions = Array.isArray(snapshot.sessions) ? snapshot.sessions : [];
  const roots = Array.isArray(snapshot.roots) ? snapshot.roots : [];
  const topLevel = getTopLevelConversations(sessions);
  const conversationUsage = aggregateUsageForConversations(
    snapshot,
    topLevel.map((s) => s.conversationId)
  );

  const activePricing = pricingConfig
    ? sanitizePricingConfig(pricingConfig)
    : { currency: DEFAULT_PRICING_CONFIG.currency, models: { ...DEFAULT_PRICING_CONFIG.models } };

  return {
    collectedAtUtc: snapshot.collectedAtUtc || '',
    hasFullHistory: Boolean(snapshot.hasFullHistory),
    roots: roots.map((r) => ({ id: r.id })),
    topLevelSessions: topLevel.map((s) => ({
      conversationId: s.conversationId,
      source: s.source,
      title: s.title,
      workspace: s.workspace,
      modelName: s.modelName,
      lastModifiedUtc: s.lastModifiedUtc,
      subagentCount: s.subagentCount
    })),
    conversationUsage,
    pricingConfig: activePricing,
    settings: {
      enabled: settings.enabled !== false,
      dataSource: settings.dataSource || 'auto',
      exportFormat: settings.exportFormat || 'csv',
      exportDirectory: settings.exportDirectory || ''
    }
  };
}

/**
 * Renders `src/ui/webview/dashboard.html` with CSP nonces and webview asset URIs.
 *
 * @param {{ cspSource?: string, cssUri?: string, scriptUri?: string, iconUri?: string, nonce?: string, version?: string }} params
 */
function renderDashboardHtml(params = {}) {
  const template = fs.readFileSync(HTML_TEMPLATE_PATH, 'utf8');
  const nonce = params.nonce || crypto.randomBytes(16).toString('hex');
  const iconHtml = params.iconUri
    ? `<img src="${escapeAttr(params.iconUri)}" class="brand-icon" alt="Antigravity Telemetry Exporter Logo" />`
    : '<div class="brand-icon-fallback">AG</div>';

  return template
    .replace(/\{\{cspSource\}\}/g, escapeAttr(params.cspSource || ''))
    .replace(/\{\{nonce\}\}/g, escapeAttr(nonce))
    .replace(/\{\{cssUri\}\}/g, escapeAttr(params.cssUri || ''))
    .replace(/\{\{scriptUri\}\}/g, escapeAttr(params.scriptUri || ''))
    .replace(/\{\{iconUri\}\}/g, escapeAttr(params.iconUri || ''))
    .replace(/\{\{iconHtml\}\}/g, iconHtml)
    .replace(/\{\{version\}\}/g, escapeAttr(params.version || ''));
}

/**
 * Manages the singleton WebviewPanel for the Antigravity Telemetry Exporter dashboard.
 *
 * @param {{
 *   extensionUri?: any,
 *   version?: string,
 *   collector: any,
 *   getSettings: () => any,
 *   setDataSource?: (source: string) => Promise<void> | void,
 *   onExport?: (options: any) => Promise<any> | any,
 *   logger?: { warn?: (msg: string) => void, error?: (msg: string) => void }
 * }} deps
 */
function createDashboardPanel(deps) {
  let panel = null;
  let disposed = false;
  const savedPricing = deps.globalState && typeof deps.globalState.get === 'function'
    ? deps.globalState.get(MODEL_PRICING_KEY)
    : null;
  let pricingConfig = savedPricing
    ? sanitizePricingConfig(savedPricing)
    : { currency: DEFAULT_PRICING_CONFIG.currency, models: { ...DEFAULT_PRICING_CONFIG.models } };

  function resolveExtensionUri() {
    if (deps.extensionUri) return deps.extensionUri;
    if (vscode.Uri && typeof vscode.Uri.file === 'function') {
      return vscode.Uri.file(path.resolve(__dirname, '../..'));
    }
    return null;
  }

  function postTelemetryUpdate(snapshot) {
    if (!panel || !panel.visible) return;
    const snap = snapshot || deps.collector.getSnapshot();
    panel.webview.postMessage({
      type: 'telemetryUpdate',
      data: buildDashboardPayload(snap, deps.getSettings(), pricingConfig)
    });
  }

  async function pickFolder(currentDir) {
    const defaultPath = currentDir || deps.getSettings().exportDirectory || os.homedir();
    const folders = await vscode.window.showOpenDialog({
      canSelectFiles: false,
      canSelectFolders: true,
      canSelectMany: false,
      openLabel: 'Select Export Folder',
      defaultUri: vscode.Uri && typeof vscode.Uri.file === 'function'
        ? vscode.Uri.file(defaultPath)
        : undefined
    });
    if (!folders || folders.length === 0) return '';
    return folders[0].fsPath || '';
  }

  async function handleMessage(msg) {
    if (!msg || typeof msg !== 'object' || !panel) return;

    if (msg.command === 'ready') {
      if (deps.collector && typeof deps.collector.ensureRecentLoaded === 'function') {
        deps.collector.ensureRecentLoaded();
      }
      postTelemetryUpdate();
    } else if (msg.command === 'loadAllData') {
      try {
        if (deps.collector) {
          if (typeof deps.collector.ensureHistoryLoaded === 'function') {
            deps.collector.ensureHistoryLoaded();
          } else {
            deps.collector.refreshLocal(false);
          }
        }
      } catch (err) {
        const message = err && err.message ? err.message : String(err);
        if (deps.logger && typeof deps.logger.warn === 'function') {
          deps.logger.warn(`Webview loadAllData failed: ${message}`);
        }
        if (vscode.window && typeof vscode.window.showErrorMessage === 'function') {
          vscode.window.showErrorMessage(message);
        }
      } finally {
        postTelemetryUpdate();
      }
    } else if (msg.command === 'refresh') {
      try {
        const snap = deps.collector.getSnapshot ? deps.collector.getSnapshot() : {};
        if (snap && snap.hasFullHistory === false) {
          deps.collector.refreshLocal(true, { minMtimeMs: Date.now() - 5 * 60 * 1000 });
        } else {
          deps.collector.refreshLocal(true);
        }
      } catch (err) {
        const message = err && err.message ? err.message : String(err);
        if (deps.logger && typeof deps.logger.warn === 'function') {
          deps.logger.warn(`Webview refresh failed: ${message}`);
        }
        if (vscode.window && typeof vscode.window.showErrorMessage === 'function') {
          vscode.window.showErrorMessage(message);
        }
      } finally {
        postTelemetryUpdate();
      }
    } else if (msg.command === 'setDataSource') {
      if (ALLOWED_DATA_SOURCES.has(msg.dataSource) && typeof deps.setDataSource === 'function') {
        await deps.setDataSource(msg.dataSource);
        postTelemetryUpdate();
      }
    } else if (msg.command === 'browseFolder') {
      const targetDir = await pickFolder();
      if (targetDir && panel) {
        panel.webview.postMessage({ type: 'folderSelected', targetDir });
      }
    } else if (msg.command === 'savePricingConfig') {
      pricingConfig = sanitizePricingConfig(msg.pricingConfig);
      if (deps.globalState && typeof deps.globalState.update === 'function') {
        await deps.globalState.update(MODEL_PRICING_KEY, pricingConfig);
      }
    } else if (msg.command === 'resetPricingConfig') {
      pricingConfig = {
        currency: DEFAULT_PRICING_CONFIG.currency,
        models: { ...DEFAULT_PRICING_CONFIG.models }
      };
      if (deps.globalState && typeof deps.globalState.update === 'function') {
        await deps.globalState.update(MODEL_PRICING_KEY, undefined);
      }
      postTelemetryUpdate();
    } else if (msg.command === 'fetchRemotePrices') {
      try {
        const fetchFn = deps.fetchRemotePricing || fetchRemotePricing;
        const remote = await fetchFn();
        pricingConfig = sanitizePricingConfig({
          currency: remote.currency || 'USD',
          sourceName: remote.sourceName,
          sourceUrl: remote.sourceUrl,
          sourceCurrency: remote.currency || 'USD',
          fxRates: pricingConfig.fxRates,
          models: remote.models
        });
        if (deps.globalState && typeof deps.globalState.update === 'function') {
          await deps.globalState.update(MODEL_PRICING_KEY, pricingConfig);
        }
        postTelemetryUpdate();
        if (panel) {
          panel.webview.postMessage({
            type: 'remotePricingResult',
            sourceName: remote.sourceName,
            sourceUrl: remote.sourceUrl,
            count: Object.keys(remote.models).length,
            currency: pricingConfig.currency
          });
        }
      } catch (err) {
        const message = err && err.message ? err.message : String(err);
        if (panel) {
          panel.webview.postMessage({ type: 'remotePricingResult', error: message });
        }
      }
    } else if (msg.command === 'fetchFxRates') {
      try {
        const fetchFx = deps.fetchRemoteFxRates || fetchRemoteFxRates;
        const fx = await fetchFx();
        pricingConfig = sanitizePricingConfig({
          ...pricingConfig,
          fxRates: fx
        });
        if (deps.globalState && typeof deps.globalState.update === 'function') {
          await deps.globalState.update(MODEL_PRICING_KEY, pricingConfig);
        }
        postTelemetryUpdate();
        if (panel) {
          panel.webview.postMessage({ type: 'fxRatesResult', fxRates: fx });
        }
      } catch (err) {
        const message = err && err.message ? err.message : String(err);
        if (panel) {
          panel.webview.postMessage({ type: 'fxRatesResult', error: message });
        }
      }
    } else if (msg.command === 'export') {
      try {
        const opts = { ...(msg.options || {}) };
        if (!opts.targetDir) {
          const picked = await pickFolder();
          if (!picked) {
            if (panel) panel.webview.postMessage({ type: 'exportResult', cancelled: true });
            return;
          }
          opts.targetDir = picked;
        }
        const result = typeof deps.onExport === 'function' ? await deps.onExport(opts) : null;
        if (panel) panel.webview.postMessage({ type: 'exportResult', result });
      } catch (err) {
        const message = err && err.message ? err.message : String(err);
        if (deps.logger && typeof deps.logger.error === 'function') {
          deps.logger.error(`Webview export failed: ${message}`);
        }
        if (panel) panel.webview.postMessage({ type: 'exportResult', error: message });
      }
    }
  }

  function show() {
    if (disposed) return null;

    if (panel) {
      panel.reveal(vscode.ViewColumn ? vscode.ViewColumn.Active : undefined);
      postTelemetryUpdate();
      return panel;
    }

    const extUri = resolveExtensionUri();
    const webviewUri = joinUri(extUri, 'src', 'ui', 'webview');
    const localResourceRoots = [];
    if (webviewUri) localResourceRoots.push(webviewUri);
    if (extUri) localResourceRoots.push(extUri);

    panel = vscode.window.createWebviewPanel(
      'antigravityTelemetryExporterDashboard',
      'Antigravity Telemetry Exporter',
      vscode.ViewColumn ? vscode.ViewColumn.Active : 1,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots
      }
    );

    const iconFileUri = joinUri(extUri, 'icon.png');
    if (iconFileUri && fs.existsSync(path.resolve(__dirname, '../../icon.png'))) {
      panel.iconPath = iconFileUri;
    }

    const cssUri = webviewUri && typeof panel.webview.asWebviewUri === 'function'
      ? panel.webview.asWebviewUri(joinUri(webviewUri, 'dashboard.css')).toString()
      : '';
    const scriptUri = webviewUri && typeof panel.webview.asWebviewUri === 'function'
      ? panel.webview.asWebviewUri(joinUri(webviewUri, 'dashboard.js')).toString()
      : '';
    const iconUri = iconFileUri && typeof panel.webview.asWebviewUri === 'function' && fs.existsSync(path.resolve(__dirname, '../../icon.png'))
      ? panel.webview.asWebviewUri(iconFileUri).toString()
      : '';

    let fallbackVersion = '';
    if (!deps.version) {
      try {
        fallbackVersion = require('../../package.json').version || '';
      } catch {
        fallbackVersion = '';
      }
    }

    panel.webview.html = renderDashboardHtml({
      cspSource: panel.webview.cspSource || '',
      cssUri,
      scriptUri,
      iconUri,
      version: deps.version || fallbackVersion
    });

    panel.webview.onDidReceiveMessage(handleMessage);
    if (typeof panel.onDidChangeViewState === 'function') {
      panel.onDidChangeViewState((e) => {
        if (e && e.webviewPanel && e.webviewPanel.visible) {
          postTelemetryUpdate();
        }
      });
    }
    panel.onDidDispose(() => {
      panel = null;
    });

    return panel;
  }

  return {
    show,
    update(snapshot) {
      postTelemetryUpdate(snapshot);
    },
    dispose() {
      disposed = true;
      if (panel) {
        panel.dispose();
        panel = null;
      }
    }
  };
}

module.exports = {
  buildDashboardPayload,
  renderDashboardHtml,
  createDashboardPanel
};
