const vscode = require('vscode');
const statusCheck = require('./statusCheck');

const COMMAND_DEFINITIONS = [
  statusCheck
];

/**
 * Registers all command modules with VS Code and pushes disposables onto context.subscriptions.
 *
 * @param {object} context
 * @param {{ logger: ReturnType<import('../utils/logger').createLogger> }} deps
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
