const test = require('node:test');
const assert = require('node:assert/strict');
const { installVscodeStub } = require('./helpers/vscodeStub');

function clearConfigCache() {
  for (const key of Object.keys(require.cache)) {
    if (key.includes('/src/config/')) {
      delete require.cache[key];
    }
  }
}

test('getSettings returns default values when configuration is unset', () => {
  const stub = installVscodeStub();
  clearConfigCache();

  try {
    const { CONFIG_SECTION, getSettings } = require('../src/config/settings');
    assert.equal(CONFIG_SECTION, 'antigravityTelemetryExporter');
    assert.deepEqual(getSettings(), {
      enabled: true,
      dataSource: 'auto',
      exportFormat: 'csv',
      exportDirectory: '',
      includeTitles: true,
      enableQuotaPolling: true,
      quotaRefreshIntervalSeconds: 60,
      sqlitePath: ''
    });
  } finally {
    stub.restore();
    clearConfigCache();
  }
});

test('getSettings reads overridden workspace configuration', () => {
  const stub = installVscodeStub({
    config: {
      'antigravityTelemetryExporter.enabled': false,
      'antigravityTelemetryExporter.exportFormat': 'json',
      'antigravityTelemetryExporter.includeTitles': false
    }
  });
  clearConfigCache();

  try {
    const { getSettings } = require('../src/config/settings');
    const settings = getSettings();
    assert.equal(settings.enabled, false);
    assert.equal(settings.exportFormat, 'json');
    assert.equal(settings.includeTitles, false);
  } finally {
    stub.restore();
    clearConfigCache();
  }
});
