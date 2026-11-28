const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  getInstallationRoots,
  parseWorkspaceInfo
} = require('../src/telemetry/roots');

function makeTempHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ag-roots-test-'));
}

test('getInstallationRoots discovers IDE and CLI roots based on dataSource preference', () => {
  const home = makeTempHome();
  try {
    fs.mkdirSync(path.join(home, '.gemini', 'antigravity', 'conversations'), { recursive: true });
    fs.mkdirSync(path.join(home, '.gemini', 'antigravity-cli', 'conversations'), { recursive: true });

    const autoRoots = getInstallationRoots({ dataSource: 'auto', homeDir: home });
    assert.deepEqual(autoRoots.map((r) => r.id), ['ide', 'cli']);
    assert.ok(autoRoots.every((r) => r.exists));

    const ideOnly = getInstallationRoots({ dataSource: 'ide', homeDir: home });
    assert.deepEqual(ideOnly.map((r) => r.id), ['ide']);

    const cliOnly = getInstallationRoots({ dataSource: 'cli', homeDir: home });
    assert.deepEqual(cliOnly.map((r) => r.id), ['cli']);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('getInstallationRoots falls back to legacy antigravity-ide when primary root is absent', () => {
  const home = makeTempHome();
  try {
    fs.mkdirSync(path.join(home, '.gemini', 'antigravity-ide'), { recursive: true });

    const autoRoots = getInstallationRoots({ dataSource: 'auto', homeDir: home });
    assert.deepEqual(autoRoots.map((r) => r.id), ['ide-legacy']);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('parseWorkspaceInfo decodes file:// URIs and handles invalid input gracefully', () => {
  const raw = JSON.stringify(['file:///home/james/Documents/my-app']);
  const info = parseWorkspaceInfo(raw);
  assert.deepEqual(info.workspacePaths, ['/home/james/Documents/my-app']);
  assert.equal(info.workspaceName, 'my-app');

  assert.deepEqual(parseWorkspaceInfo('not-json'), { workspacePaths: [], workspaceName: '' });
  assert.deepEqual(parseWorkspaceInfo(null), { workspacePaths: [], workspaceName: '' });
});
