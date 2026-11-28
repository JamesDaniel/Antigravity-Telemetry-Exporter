const vscode = require('vscode');

/**
 * Creates a lightweight OutputChannel-backed logger with dispose support.
 *
 * @param {string} channelName
 */
function createLogger(channelName) {
  const channel = vscode.window.createOutputChannel(channelName);

  return {
    /** @param {string} message */
    info(message) {
      channel.appendLine(`[INFO] ${message}`);
    },
    /** @param {string} message */
    warn(message) {
      channel.appendLine(`[WARN] ${message}`);
    },
    /** @param {string} message */
    error(message) {
      channel.appendLine(`[ERROR] ${message}`);
    },
    show(preserveFocus = true) {
      channel.show(preserveFocus);
    },
    dispose() {
      channel.dispose();
    }
  };
}

module.exports = { createLogger };
