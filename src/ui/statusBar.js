const vscode = require('vscode');

/**
 * Compact right-aligned status bar HUD with diff-checked updates to prevent tooltip flicker.
 *
 * Adapted from Antigravity-Telemetry (MIT) and antigravity-cockpit (MIT).
 */
function createStatusBar() {
  const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  item.command = 'antigravityTelemetryExporter.exportTelemetry';

  let lastText = '';
  let lastTooltip = '';
  let shown = false;

  function formatCompact(n) {
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
    if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
    return String(n);
  }

  /**
   * Updates the status bar text and tooltip only when values actually change.
   *
   * @param {{ sessions: any[], turns: any[], quota?: { isLive: boolean, buckets: any[] } }} snapshot
   */
  function update(snapshot) {
    const sessionsCount = snapshot.sessions ? snapshot.sessions.length : 0;
    const turnsCount = snapshot.turns ? snapshot.turns.length : 0;

    let quotaPart = '';
    if (snapshot.quota && snapshot.quota.isLive && snapshot.quota.buckets.length > 0) {
      const fiveH = snapshot.quota.buckets.find((b) => b.pool === 'gemini' && b.window === '5h') ||
        snapshot.quota.buckets[0];
      if (fiveH) quotaPart = ` · ${fiveH.remainingPct}%`;
    }

    const nextText = `$(database) AG: ${sessionsCount}s/${formatCompact(turnsCount)}t${quotaPart}`;
    if (nextText !== lastText) {
      item.text = nextText;
      lastText = nextText;
    }

    const lines = [
      '**Antigravity Telemetry Exporter**',
      '',
      `- Sessions indexed: **${sessionsCount}**`,
      `- Turns indexed: **${turnsCount}**`,
      `- Live quota: **${snapshot.quota && snapshot.quota.isLive ? 'Connected' : 'Offline'}**`,
      '',
      '[Export Telemetry](command:antigravityTelemetryExporter.exportTelemetry) · [Refresh Now](command:antigravityTelemetryExporter.refreshNow)'
    ];
    const nextTooltipStr = lines.join('\n');
    if (nextTooltipStr !== lastTooltip) {
      const md = new vscode.MarkdownString(nextTooltipStr);
      md.isTrusted = {
        enabledCommands: [
          'antigravityTelemetryExporter.exportTelemetry',
          'antigravityTelemetryExporter.refreshNow'
        ]
      };
      item.tooltip = md;
      lastTooltip = nextTooltipStr;
    }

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
