const id = 'antigravityTelemetryExporter.openDashboard';

/**
 * Opens or focuses the Antigravity Telemetry Exporter webview dashboard.
 *
 * @param {{ dashboard?: { show: () => any } }} deps
 */
function execute({ dashboard }) {
  if (!dashboard) return null;
  return dashboard.show();
}

module.exports = { id, execute };
