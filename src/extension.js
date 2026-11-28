const { createLogger } = require('./utils/logger');
const { registerCommands } = require('./commands');

/**
 * Extension activation entry point.
 * Keep this file as a thin composition root; place feature logic in dedicated modules.
 *
 * @param {object} context
 */
function activate(context) {
  const logger = createLogger('Antigravity Telemetry Exporter');
  context.subscriptions.push(logger);

  registerCommands(context, { logger });
  logger.info('Extension activated.');
}

/**
 * Extension deactivation hook.
 */
function deactivate() {}

module.exports = { activate, deactivate };
