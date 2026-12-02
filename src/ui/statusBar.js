const vscode = require('vscode');

/**
 * Compact right-aligned status bar button that opens the exporter dashboard.
 */
function createStatusBar() {
  const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  item.name = 'Antigravity Telemetry Exporter';
  item.command = 'antigravityTelemetryExporter.openDashboard';
  item.text = '$(database) AG Exporter';

  let shown = false;

  function update() {
    if (!shown) {
      item.show();
      shown = true;
    }
  }

  return {
    update,
    hide() {
      if (shown) {
        item.hide();
        shown = false;
      }
    },
    dispose() {
      item.dispose();
    }
  };
}

module.exports = { createStatusBar };
