const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { installVscodeStub } = require('./helpers/vscodeStub');

function clearSrcCache() {
  for (const key of Object.keys(require.cache)) {
    if (key.includes('/src/')) {
      delete require.cache[key];
    }
  }
}

test('activate registers commands, status bar, public API, and exports 3-file CSV/JSON bundles', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-ext-test-'));
  const exportDir = path.join(tempDir, 'out');
  const stub = installVscodeStub({
    config: {
      'antigravityTelemetryExporter.enableQuotaPolling': false,
      'antigravityTelemetryExporter.exportDirectory': exportDir
    }
  });
  clearSrcCache();

  try {
    const { activate, deactivate } = require('../src/extension');
    const state = new Map();
    const context = {
      subscriptions: [],
      globalStorageUri: { fsPath: path.join(tempDir, 'storage') },
      globalState: {
        get: (k) => state.get(k),
        update: (k, v) => state.set(k, v)
      }
    };

    const api = activate(context);

    assert.ok(api && typeof api.getSnapshot === 'function');
    assert.ok(typeof api.exportNow === 'function');
    assert.ok(stub.registeredCommands.has('antigravityTelemetryExporter.openDashboard'));
    assert.ok(stub.registeredCommands.has('antigravityTelemetryExporter.statusCheck'));
    assert.ok(stub.registeredCommands.has('antigravityTelemetryExporter.exportTelemetry'));
    assert.ok(stub.registeredCommands.has('antigravityTelemetryExporter.refreshNow'));
    assert.equal(stub.statusBarItems.length, 1);
    assert.equal(stub.statusBarItems[0].visible, true);
    assert.equal(stub.statusBarItems[0].showCalls, 1);
    assert.equal(stub.statusBarItems[0].command, 'antigravityTelemetryExporter.openDashboard');
    assert.equal(stub.statusBarItems[0].tooltip, undefined);

    stub.registeredCommands.get('antigravityTelemetryExporter.openDashboard')();
    assert.equal(stub.webviewPanels.length, 1);
    assert.ok(stub.webviewPanels[0].webview.html.includes('Antigravity Telemetry Exporter'));

    stub.registeredCommands.get('antigravityTelemetryExporter.statusCheck')();
    assert.ok(stub.infoMessages[0].includes('Antigravity Telemetry Exporter is ready'));

    const csvResult = await stub.registeredCommands.get('antigravityTelemetryExporter.exportTelemetry')({
      format: 'csv',
      targetDir: exportDir
    });
    assert.equal(csvResult.written.length, 3);
    assert.ok(fs.existsSync(path.join(exportDir, 'turns.csv')));
    assert.ok(fs.existsSync(path.join(exportDir, 'sessions.csv')));
    assert.ok(fs.existsSync(path.join(exportDir, 'quota_snapshots.csv')));

    const jsonResult = api.exportNow({ format: 'json', targetDir: exportDir });
    assert.equal(jsonResult.written.length, 3);
    assert.ok(fs.existsSync(path.join(exportDir, 'turns.json')));
    assert.ok(fs.existsSync(path.join(exportDir, 'sessions.json')));
    assert.ok(fs.existsSync(path.join(exportDir, 'quota_snapshots.json')));

    assert.doesNotThrow(() => deactivate());
  } finally {
    stub.restore();
    clearSrcCache();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
