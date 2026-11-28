const test = require('node:test');
const assert = require('node:assert/strict');
const { installVscodeStub } = require('./helpers/vscodeStub');

function clearSrcCache() {
  for (const key of Object.keys(require.cache)) {
    if (key.includes('/src/')) {
      delete require.cache[key];
    }
  }
}

test('activate registers logger and statusCheck command, and command executes cleanly', () => {
  const stub = installVscodeStub();
  clearSrcCache();

  try {
    const { activate, deactivate } = require('../src/extension');
    const context = { subscriptions: [] };

    activate(context);

    assert.equal(context.subscriptions.length, 2);
    assert.ok(stub.registeredCommands.has('antigravityTelemetryExporter.statusCheck'));
    assert.ok(stub.loggedLines.some((line) => line.includes('Extension activated.')));

    const handler = stub.registeredCommands.get('antigravityTelemetryExporter.statusCheck');
    handler();

    assert.equal(stub.infoMessages.length, 1);
    assert.equal(stub.infoMessages[0], 'Antigravity Telemetry Exporter is ready.');
    assert.doesNotThrow(() => deactivate());
  } finally {
    stub.restore();
    clearSrcCache();
  }
});
