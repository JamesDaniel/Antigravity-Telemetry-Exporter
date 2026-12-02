const vscode = require('vscode');
const statusCheck = require('./statusCheck');
const exportTelemetry = require('./exportTelemetry');
const refreshNow = require('./refreshNow');
const openDashboard = require('./openDashboard');

const COMMAND_DEFINITIONS = [
  statusCheck,
  exportTelemetry,
  refreshNow,
  openDashboard
];

/**
 * Registers all command modules with VS Code and pushes disposables onto context.subscriptions.
 *
 * @param {object} context
 * @param {{ logger: any, collector: any }} deps
 */
function registerCommands(context, deps) {
  for (const def of COMMAND_DEFINITIONS) {
    const disposable = vscode.commands.registerCommand(
      def.id,
      (...args) => def.execute(deps, ...args)
    );
    context.subscriptions.push(disposable);
  }
}

module.exports = {
  COMMAND_DEFINITIONS,
  registerCommands
};
