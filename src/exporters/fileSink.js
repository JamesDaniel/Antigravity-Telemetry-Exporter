const fs = require('fs');
const path = require('path');

/**
 * Writes an export bundle atomically (`.tmp` -> `renameSync`) into `targetDir`.
 *
 * @param {string} targetDir
 * @param {Array<{ filename: string, content: string, rowCount: number }>} files
 * @returns {Array<{ filename: string, filePath: string, bytes: number, rowCount: number }>}
 */
function writeExportBundle(targetDir, files) {
  fs.mkdirSync(targetDir, { recursive: true });
  const written = [];

  for (const file of files) {
    const filePath = path.join(targetDir, file.filename);
    const tmpPath = `${filePath}.tmp`;
    const bytes = Buffer.byteLength(file.content, 'utf8');
    fs.writeFileSync(tmpPath, file.content, 'utf8');
    fs.renameSync(tmpPath, filePath);
    written.push({
      filename: file.filename,
      filePath,
      bytes,
      rowCount: file.rowCount
    });
  }

  return written;
}

module.exports = { writeExportBundle };
