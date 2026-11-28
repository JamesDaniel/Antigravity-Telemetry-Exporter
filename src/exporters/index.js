const { formatCsvBundle } = require('./csvExporter');
const { formatJsonBundle } = require('./jsonExporter');
const { writeExportBundle } = require('./fileSink');

/**
 * Formats and writes the 3-file telemetry export bundle (`turns`, `sessions`, `quota_snapshots`)
 * in either CSV or JSON format.
 *
 * @param {object} snapshot
 * @param {{ format?: 'csv' | 'json', targetDir: string, includeTitles?: boolean }} options
 */
function exportTelemetryBundle(snapshot, options) {
  const format = (options.format || 'csv').toLowerCase() === 'json' ? 'json' : 'csv';
  const files = format === 'json'
    ? formatJsonBundle(snapshot, { includeTitles: options.includeTitles })
    : formatCsvBundle(snapshot, { includeTitles: options.includeTitles });

  const written = writeExportBundle(options.targetDir, files);
  return { format, targetDir: options.targetDir, written };
}

module.exports = { exportTelemetryBundle };
