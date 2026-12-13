const { formatCsvBundle } = require('./csvExporter');
const { formatJsonBundle } = require('./jsonExporter');
const { writeExportBundle } = require('./fileSink');
const { filterSnapshot } = require('./filter');

/**
 * Formats and writes the 2-file telemetry export bundle (`turns`, `sessions`)
 * in either CSV or JSON format, with optional date-range and single-conversation filtering.
 *
 * @param {object} snapshot
 * @param {{
 *   format?: 'csv' | 'json',
 *   targetDir: string,
 *   includeTitles?: boolean,
 *   dateRange?: string,
 *   sinceUtc?: string,
 *   untilUtc?: string,
 *   conversationId?: string,
 *   conversationIds?: string[],
 *   now?: Date | number | string
 * }} options
 */
function exportTelemetryBundle(snapshot, options) {
  const filtered = filterSnapshot(snapshot, {
    dateRange: options.dateRange,
    sinceUtc: options.sinceUtc,
    untilUtc: options.untilUtc,
    conversationId: options.conversationId,
    conversationIds: options.conversationIds,
    now: options.now
  });
  const format = (options.format || 'csv').toLowerCase() === 'json' ? 'json' : 'csv';
  const files = format === 'json'
    ? formatJsonBundle(filtered, { includeTitles: options.includeTitles })
    : formatCsvBundle(filtered, { includeTitles: options.includeTitles });

  const written = writeExportBundle(options.targetDir, files);
  return { format, targetDir: options.targetDir, written };
}

module.exports = { exportTelemetryBundle };
