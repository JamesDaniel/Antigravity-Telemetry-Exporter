const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { installVscodeStub } = require('./helpers/vscodeStub');

function clearDashboardCache() {
  for (const key of Object.keys(require.cache)) {
    if (key.includes('/src/ui/dashboardPanel.js') || key.includes('/src/commands/openDashboard.js')) {
      delete require.cache[key];
    }
  }
}

test('renderDashboardHtml injects CSP nonce, asset URIs, and version without inline handlers', () => {
  const stub = installVscodeStub();
  clearDashboardCache();
  try {
    const { renderDashboardHtml } = require('../src/ui/dashboardPanel');
    const html = renderDashboardHtml({
      cspSource: 'vscode-webview:',
      cssUri: 'vscode-webview://css/dashboard.css',
      scriptUri: 'vscode-webview://js/dashboard.js',
      iconUri: 'vscode-webview://icon.png',
      nonce: 'abc123',
      version: '0.1.2'
    });

    assert.ok(html.includes("script-src 'nonce-abc123'"));
    assert.ok(html.includes('href="vscode-webview://css/dashboard.css"'));
    assert.ok(html.includes('src="vscode-webview://js/dashboard.js"'));
    assert.ok(html.includes('v0.1.2'));
    assert.ok(html.includes('id="loadAllBtn"'));
    assert.ok(!html.includes('{{locale}}'));
    assert.ok(html.includes('id="exportDate"') && html.includes('type="date"'));
    assert.ok(html.includes('id="conversationCostBox"'));
    assert.ok(html.includes('id="convModelsTbody"'));
    assert.ok(html.includes('id="fetchRemotePricesBtn"'));
    assert.ok(html.includes('id="fetchFxBtn"'));
    assert.ok(html.includes('Pay-as-you-go Price Estimate'));
    assert.ok(html.includes('id="resetPricingBtn"'));
    assert.equal(html.includes('loadBillingCsvBtn'), false);
    assert.equal(html.includes('exportDateRange'), false);
    assert.equal(html.includes('kpiSessions'), false);
    assert.equal(html.includes('kpiTurns'), false);
    assert.equal(html.includes('kpiTokens'), false);
    assert.equal(html.includes('quotaBuckets'), false);
    assert.equal(/\sonclick=/i.test(html), false);
    assert.equal(/\sonchange=/i.test(html), false);

    // Every getElementById(...) in dashboard.js must exist in dashboard.html
    const clientJs = fs.readFileSync(path.resolve(__dirname, '../src/ui/webview/dashboard.js'), 'utf8');
    for (const match of clientJs.matchAll(/document\.getElementById\('([^']+)'\)/g)) {
      assert.ok(html.includes(`id="${match[1]}"`), `Missing DOM element id="${match[1]}" in dashboard.html`);
    }

    const { resolveDisplayLocale } = require('../src/ui/dashboardPanel');
    assert.equal(resolveDisplayLocale({ lcTime: 'en_IE.UTF-8' }), 'en-IE');
    assert.equal(resolveDisplayLocale({ lcTime: '', lcAll: '', vscodeLanguage: 'en', intlLocale: 'en-US', timeZone: 'Europe/Dublin' }), 'en-IE');
    assert.equal(resolveDisplayLocale({ lcTime: '', lcAll: '', vscodeLanguage: 'en', intlLocale: 'en-US', timeZone: 'Europe/London' }), 'en-GB');
    assert.equal(resolveDisplayLocale({ lcTime: '', lcAll: '', vscodeLanguage: 'en', intlLocale: 'en-US', timeZone: 'America/New_York' }), 'en-US');
  } finally {
    stub.restore();
    clearDashboardCache();
  }
});

test('createDashboardPanel reuses singleton panel and handles ready, refresh, setDataSource, browseFolder, and export', async () => {
  const stub = installVscodeStub({
    openDialogResult: [{ fsPath: '/tmp/picked-export-dir' }]
  });
  clearDashboardCache();

  try {
    const { createDashboardPanel } = require('../src/ui/dashboardPanel');
    const snapshot = {
      collectedAtUtc: '2026-12-02T20:00:00.000Z',
      roots: [{ id: 'ide' }],
      sessions: [
        {
          conversationId: 'conv-1',
          parentConversationId: '',
          nestingDepth: 0,
          source: 'ide',
          title: 'Main Chat',
          lastModifiedUtc: '2026-12-02T19:59:00.000Z',
          calls: 4,
          modelName: 'gemini-4-neon',
          totalNonCachedInput: 1000,
          totalCachedInput: 2000,
          totalOutput: 500,
          compactionsCount: 0,
          cacheVolumeRate: 66.7
        },
        {
          conversationId: 'sub-1',
          parentConversationId: 'conv-1',
          nestingDepth: 1,
          source: 'ide',
          title: 'Subagent',
          lastModifiedUtc: '2026-12-02T19:58:00.000Z',
          calls: 2,
          modelName: 'gemini-3.8-flash-n',
          totalNonCachedInput: 200,
          totalCachedInput: 100,
          totalOutput: 50,
          compactionsCount: 0,
          cacheVolumeRate: 33.3
        }
      ],
      turns: [
        { conversationId: 'conv-1', turnIdx: 0, modelName: 'gemini-4-neon', nonCachedInput: 1000, cachedInput: 2000, outputTokens: 500 },
        { conversationId: 'sub-1', turnIdx: 1, modelName: 'gemini-3.8-flash-n', nonCachedInput: 200, cachedInput: 100, outputTokens: 50 }
      ]
    };

    let refreshLocalCalls = 0;
    let ensureHistoryCalls = 0;
    let updatedSource = '';
    let exportCalls = [];

    const stateMap = new Map();
    const dashboard = createDashboardPanel({
      extensionUri: { fsPath: path.resolve(__dirname, '..') },
      globalState: {
        get: (k) => stateMap.get(k),
        update: (k, v) => {
          if (v === undefined) stateMap.delete(k);
          else stateMap.set(k, v);
        }
      },
      version: '0.1.2',
      collector: {
        getSnapshot: () => snapshot,
        ensureRecentLoaded: () => {},
        ensureHistoryLoaded: () => { ensureHistoryCalls++; },
        refreshLocal: () => { refreshLocalCalls++; }
      },
      getSettings: () => ({
        enabled: true,
        dataSource: updatedSource || 'auto',
        exportFormat: 'csv',
        exportDirectory: ''
      }),
      fetchRemotePricing: async () => ({
        currency: 'USD',
        sourceName: 'LiteLLM (GitHub)',
        sourceUrl: 'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json',
        models: {
          'gemini-2.5-pro': { input: 1.25, cached: 0.3125, output: 10 }
        }
      }),
      fetchRemoteFxRates: async () => ({
        base: 'USD',
        date: '2026-12-02',
        sourceName: 'ECB (Frankfurter)',
        sourceUrl: 'https://api.frankfurter.dev/v1/latest?base=USD&symbols=EUR,GBP',
        rates: { USD: 1, EUR: 0.8981, GBP: 0.78 }
      }),
      setDataSource: async (src) => { updatedSource = src; },
      onExport: async (opts) => {
        exportCalls.push(opts);
        return { format: opts.format || 'csv', targetDir: opts.targetDir, written: [{ filename: 'turns.csv', rowCount: 2 }] };
      }
    });

    const panel1 = dashboard.show();
    const panel2 = dashboard.show();
    assert.equal(panel1, panel2);
    assert.equal(panel1.revealCalls, 1);

    await panel1._emitMessage({ command: 'ready' });
    const readyMsg = panel1.postedMessages.at(-1);
    assert.equal(readyMsg.type, 'telemetryUpdate');
    assert.equal(readyMsg.data.turnsCount, undefined);
    assert.equal(readyMsg.data.sessions, undefined);
    assert.equal(readyMsg.data.quota, undefined);
    assert.equal(readyMsg.data.topLevelSessions.length, 1);
    assert.equal(readyMsg.data.topLevelSessions[0].subagentCount, 1);
    assert.equal(readyMsg.data.topLevelSessions[0].calls, undefined);
    assert.ok(readyMsg.data.conversationUsage['conv-1']);
    assert.equal(readyMsg.data.conversationUsage['conv-1'].length, 2);
    assert.ok(readyMsg.data.pricingConfig.models['gemini-4-neon']);

    await panel1._emitMessage({
      command: 'savePricingConfig',
      pricingConfig: {
        currency: 'USD',
        sourceUrl: 'javascript:alert(1)',
        models: { 'gemini-4-neon': { input: 3.3, cached: 0.165, output: 16.5 } }
      }
    });
    assert.equal(stateMap.get('modelPricingConfig').currency, 'USD');
    assert.equal(stateMap.get('modelPricingConfig').models['gemini-4-neon'].input, 3.3);
    assert.equal(stateMap.get('modelPricingConfig').sourceUrl, undefined, 'non-https source URLs must be dropped');

    await panel1._emitMessage({ command: 'resetPricingConfig' });
    assert.equal(stateMap.has('modelPricingConfig'), false);
    assert.equal(panel1.postedMessages.at(-1).data.pricingConfig.currency, 'EUR');

    await panel1._emitMessage({ command: 'fetchRemotePrices' });
    assert.equal(stateMap.get('modelPricingConfig').currency, 'USD');
    assert.equal(stateMap.get('modelPricingConfig').models['gemini-2.5-pro'].input, 1.25);
    assert.equal(stateMap.get('modelPricingConfig').models['gemini-4-neon'], undefined);
    assert.equal(panel1.postedMessages.at(-1).type, 'remotePricingResult');
    assert.equal(panel1.postedMessages.at(-1).sourceName, 'LiteLLM (GitHub)');
    assert.equal(
      panel1.postedMessages.at(-1).sourceUrl,
      'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json'
    );

    await panel1._emitMessage({ command: 'fetchFxRates' });
    assert.equal(stateMap.get('modelPricingConfig').fxRates.rates.EUR, 0.8981);
    assert.equal(panel1.postedMessages.at(-1).type, 'fxRatesResult');
    assert.equal(panel1.postedMessages.at(-1).fxRates.sourceName, 'ECB (Frankfurter)');

    await panel1._emitMessage({ command: 'refresh' });
    assert.equal(refreshLocalCalls, 1);

    await panel1._emitMessage({ command: 'loadAllData' });
    assert.equal(ensureHistoryCalls, 1);

    await panel1._emitMessage({ command: 'setDataSource', dataSource: 'cli' });
    assert.equal(updatedSource, 'cli');

    await panel1._emitMessage({ command: 'browseFolder' });
    assert.deepEqual(panel1.postedMessages.at(-1), {
      type: 'folderSelected',
      targetDir: '/tmp/picked-export-dir'
    });

    await panel1._emitMessage({
      command: 'export',
      options: {
        scope: 'all',
        sinceUtc: '2026-12-02T00:00:00.000Z',
        untilUtc: '2026-12-02T23:59:59.999Z',
        format: 'json'
      }
    });
    assert.equal(exportCalls.length, 1);
    assert.equal(exportCalls[0].targetDir, '/tmp/picked-export-dir');
    assert.equal(exportCalls[0].sinceUtc, '2026-12-02T00:00:00.000Z');
    assert.equal(exportCalls[0].untilUtc, '2026-12-02T23:59:59.999Z');
    assert.equal(exportCalls[0].format, 'json');
    assert.equal(panel1.postedMessages.at(-1).type, 'exportResult');
    assert.equal(panel1.postedMessages.at(-1).result.written[0].filename, 'turns.csv');

    dashboard.dispose();
  } finally {
    stub.restore();
    clearDashboardCache();
  }
});
