const fs = require('fs');
const os = require('os');
const path = require('path');
const { fileURLToPath } = require('url');

/**
 * Discovers local Antigravity telemetry storage roots (IDE, CLI, and legacy IDE).
 *
 * Adapted from Antigravity-Telemetry (MIT) and antigravity-cockpit (MIT).
 *
 * @param {{ dataSource?: string, homeDir?: string }} [options]
 * @returns {Array<{ id: string, name: string, rootDir: string, convDir: string, summariesDb: string, exists: boolean }>}
 */
function getInstallationRoots(options = {}) {
  const pref = (options.dataSource || 'auto').toLowerCase();
  const userHome = options.homeDir || os.homedir();

  const ideDir = path.join(userHome, '.gemini', 'antigravity');
  const cliDir = path.join(userHome, '.gemini', 'antigravity-cli');
  const legacyIdeDir = path.join(userHome, '.gemini', 'antigravity-ide');

  const makeRoot = (id, name, rootDir) => ({
    id,
    name,
    rootDir,
    convDir: path.join(rootDir, 'conversations'),
    summariesDb: path.join(rootDir, 'conversation_summaries.db'),
    exists: fs.existsSync(rootDir)
  });

  const ideRoot = makeRoot('ide', 'Antigravity IDE', ideDir);
  const cliRoot = makeRoot('cli', 'Antigravity CLI', cliDir);
  const legacyRoot = makeRoot('ide-legacy', 'Antigravity IDE (Legacy)', legacyIdeDir);

  const roots = [];
  if (pref === 'ide' || pref === 'extension') {
    if (ideRoot.exists) roots.push(ideRoot);
    else if (legacyRoot.exists) roots.push(legacyRoot);
  } else if (pref === 'cli') {
    if (cliRoot.exists) roots.push(cliRoot);
  } else if (pref === 'all' || pref === 'both') {
    if (ideRoot.exists) roots.push(ideRoot);
    if (cliRoot.exists) roots.push(cliRoot);
    if (legacyRoot.exists) roots.push(legacyRoot);
  } else {
    // 'auto': include both primary IDE and CLI roots when present so exports capture full usage
    if (ideRoot.exists) roots.push(ideRoot);
    if (cliRoot.exists) roots.push(cliRoot);
    if (roots.length === 0 && legacyRoot.exists) roots.push(legacyRoot);
  }

  return roots;
}

/**
 * Parses a JSON array (or string array) of workspace URIs into local filesystem paths
 * and a concise display name (basename of the primary workspace).
 *
 * @param {string | string[] | null | undefined} rawUris
 * @returns {{ workspacePaths: string[], workspaceName: string }}
 */
function parseWorkspaceInfo(rawUris) {
  let list = [];
  if (Array.isArray(rawUris)) {
    list = rawUris;
  } else if (typeof rawUris === 'string' && rawUris.trim()) {
    try {
      const parsed = JSON.parse(rawUris);
      if (Array.isArray(parsed)) list = parsed;
    } catch {
      return { workspacePaths: [], workspaceName: '' };
    }
  } else {
    return { workspacePaths: [], workspaceName: '' };
  }

  const workspacePaths = [];
  for (const uri of list) {
    if (typeof uri !== 'string' || !uri.trim()) continue;
    try {
      workspacePaths.push(uri.startsWith('file://') ? fileURLToPath(uri) : uri);
    } catch {
      workspacePaths.push(uri);
    }
  }

  const primary = workspacePaths[0] || '';
  const workspaceName = primary ? (path.basename(primary) || primary) : '';
  return { workspacePaths, workspaceName };
}

module.exports = {
  getInstallationRoots,
  parseWorkspaceInfo
};
