const http = require('http');
const https = require('https');
const { execFile } = require('child_process');

/**
 * Local loopback Language Server RPC client for live Antigravity quota & model discovery.
 *
 * Adapted from antigravity-cockpit (MIT) with restored globalState cache and IPv6 `[::1]` support.
 */

const QUOTA_PATH = '/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary';
const STATUS_PATH = '/exa.language_server_pb.LanguageServerService/GetUserStatus';

function execFileAsync(bin, args, timeout = 3000) {
  return new Promise((resolve) => {
    execFile(bin, args, { timeout, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
      resolve(err ? '' : String(stdout || ''));
    });
  });
}

/**
 * Extracts `{ pid, token, basePort }` candidates from `ps` output lines.
 *
 * @param {string} stdout
 */
function parseUnixProcessList(stdout) {
  const results = [];
  for (const line of String(stdout || '').split('\n')) {
    if (!/language_server/i.test(line) || line.includes('grep')) continue;
    const pidMatch = line.trim().match(/^(\d+)/);
    const tokenMatch = line.match(/--csrf_token[\s=]+([a-zA-Z0-9-]+)/);
    if (!pidMatch || !tokenMatch) continue;
    const baseMatch = line.match(/--extension_server_port[\s=]+(\d+)/);
    results.push({
      pid: pidMatch[1],
      token: tokenMatch[1],
      basePort: baseMatch ? parseInt(baseMatch[1], 10) : null
    });
  }
  return results;
}

/**
 * Extracts listening TCP port numbers from `ss -tulpn`, `lsof`, or `netstat -ano` output,
 * including IPv6 bracketed loopback (`[::1]:port`).
 *
 * @param {string} stdout
 * @param {string} [filterPid]
 * @returns {number[]}
 */
function parseListeningPorts(stdout, filterPid) {
  const ports = [];
  const pidRe = filterPid ? new RegExp(`(?:pid=|\\b)${String(filterPid).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`) : null;
  for (const line of String(stdout || '').split('\n')) {
    if (pidRe && !pidRe.test(line)) continue;
    const ssMatch = line.match(/(?:127\.0\.0\.1(?:%\S+)?|0\.0\.0\.0|\*|\[::1\]|::1|\[::\]|::):(\d+)/);
    const lsofMatch = line.match(/[:.](\d+)\s+\(LISTEN\)/);
    const netstatMatch = line.includes('LISTENING') ? line.trim().split(/\s+/)[1] : null;

    let port = null;
    if (ssMatch) port = parseInt(ssMatch[1], 10);
    else if (lsofMatch) port = parseInt(lsofMatch[1], 10);
    else if (netstatMatch) {
      const tail = netstatMatch.split(':').pop();
      port = parseInt(tail, 10);
    }

    if (Number.isInteger(port) && port > 0 && port <= 65535 && !ports.includes(port)) {
      ports.push(port);
    }
  }
  return ports;
}

/**
 * Normalizes a `RetrieveUserQuotaSummary` JSON response into flat bucket rows.
 *
 * @param {any} parsed
 * @param {string} [capturedAtUtc]
 */
function parseQuotaSummaryResponse(parsed, capturedAtUtc = new Date().toISOString()) {
  const groups =
    parsed && parsed.response && Array.isArray(parsed.response.groups)
      ? parsed.response.groups
      : parsed && Array.isArray(parsed.groups)
        ? parsed.groups
        : null;
  if (!groups) return null;

  const buckets = [];
  for (const group of groups) {
    const displayName = String(group.displayName || '');
    const pool = displayName.toLowerCase().includes('gemini') ? 'gemini' : 'claude';
    for (const b of group.buckets || []) {
      const remainingPct = Math.round((Number(b.remainingFraction) || 0) * 100);
      let resetTimeUtc = '';
      if (b.resetTime) {
        const ms = Date.parse(b.resetTime);
        if (Number.isFinite(ms)) resetTimeUtc = new Date(ms).toISOString();
      }
      buckets.push({
        capturedAtUtc,
        pool,
        window: String(b.window || ''),
        remainingPct,
        resetTimeUtc
      });
    }
  }
  return buckets;
}

/**
 * Extracts available model labels from `GetUserStatus` JSON response.
 *
 * @param {any} parsed
 * @returns {string[]}
 */
function parseUserStatusModels(parsed) {
  const configs =
    parsed &&
    parsed.userStatus &&
    parsed.userStatus.cascadeModelConfigData &&
    Array.isArray(parsed.userStatus.cascadeModelConfigData.clientModelConfigs)
      ? parsed.userStatus.cascadeModelConfigData.clientModelConfigs
      : [];
  const models = [];
  for (const m of configs) {
    if (m && typeof m.label === 'string' && m.label && !models.includes(m.label)) {
      models.push(m.label);
    }
  }
  return models;
}

function postLocalRpcOnce(transport, hostname, port, token, endpointPath, body, timeoutMs = 800) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = transport.request(
      {
        hostname,
        port,
        path: endpointPath,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-codeium-csrf-token': token,
          'X-CSRF-Token': token,
          'Content-Length': Buffer.byteLength(payload)
        },
        ...(transport === https ? { rejectUnauthorized: false } : {}),
        timeout: timeoutMs
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => { data += chunk; });
        res.on('end', () => {
          try {
            resolve(JSON.parse(data));
          } catch (err) {
            reject(err);
          }
        });
      }
    );
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('RPC timeout'));
    });
    req.write(payload);
    req.end();
  });
}

/**
 * Performs a loopback HTTPS POST (falling back to HTTP / IPv6 `[::1]`) to the local Language Server.
 *
 * @param {number} port
 * @param {string} token
 * @param {string} endpointPath
 * @param {object} body
 * @param {number} [timeoutMs]
 */
async function postLocalRpc(port, token, endpointPath, body, timeoutMs = 800) {
  const attempts = [
    [https, '127.0.0.1'],
    [http, '127.0.0.1'],
    [https, '::1'],
    [http, '::1']
  ];
  let firstErr = null;
  for (const [transport, host] of attempts) {
    try {
      return await postLocalRpcOnce(transport, host, port, token, endpointPath, body, timeoutMs);
    } catch (err) {
      if (!firstErr) firstErr = err;
    }
  }
  throw firstErr;
}

/**
 * Creates a quota client instance with optional globalState persistence and injectable RPC transport.
 *
 * @param {{
 *   globalState?: { get: (k: string) => any, update: (k: string, v: any) => any },
 *   rpc?: (port: number, token: string, endpointPath: string, body: object, timeoutMs?: number) => Promise<any>,
 *   platform?: string
 * }} [options]
 */
function createQuotaClient(options = {}) {
  const globalState = options.globalState || null;
  const rpc = options.rpc || postLocalRpc;
  const platform = options.platform || process.platform;

  let cachedPort = globalState ? globalState.get('antigravityTelemetryExporter.cachedPort') || null : null;
  let cachedToken = globalState ? globalState.get('antigravityTelemetryExporter.cachedToken') || null : null;

  function persistCache(port, token) {
    cachedPort = port;
    cachedToken = token;
    if (globalState) {
      Promise.resolve(globalState.update('antigravityTelemetryExporter.cachedPort', port)).catch(() => {});
      Promise.resolve(globalState.update('antigravityTelemetryExporter.cachedToken', token)).catch(() => {});
    }
  }

  async function tryEndpoint(port, token) {
    const json = await rpc(port, token, QUOTA_PATH, { forceRefresh: true }, 800);
    const buckets = parseQuotaSummaryResponse(json);
    if (!buckets) throw new Error('Invalid quota summary payload');
    return { port, token, buckets };
  }

  async function discoverCandidates() {
    if (platform === 'win32') {
      const psCmd = 'Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match "csrf_token" } | Select-Object ProcessId, CommandLine | ConvertTo-Json -Compress';
      const procOut = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psCmd]);
      if (!procOut.trim()) return [];
      let procs = [];
      try {
        const parsed = JSON.parse(procOut.trim());
        procs = Array.isArray(parsed) ? parsed : [parsed];
      } catch {
        return [];
      }
      const netOut = await execFileAsync('netstat', ['-ano'], 2000);
      return procs
        .map((p) => {
          const cmd = String(p.CommandLine || '');
          const tm = cmd.match(/--csrf_token[\s=]+([a-zA-Z0-9-]+)/);
          if (!tm) return null;
          return {
            pid: String(p.ProcessId),
            token: tm[1],
            ports: parseListeningPorts(netOut, String(p.ProcessId)),
            basePort: null
          };
        })
        .filter(Boolean);
    }

    const psOut = await execFileAsync('ps', ['-ww', '-eo', 'pid,command'], 3000);
    const procs = parseUnixProcessList(psOut);
    if (procs.length === 0) return [];

    // Run `ss -tulpn` once on Linux; fall back to `lsof` per PID whenever `ss` yields no ports for that PID
    const sharedSsOut = platform !== 'darwin' ? await execFileAsync('ss', ['-tulpn'], 2000) : '';

    const candidates = [];
    for (const p of procs) {
      let ports = sharedSsOut ? parseListeningPorts(sharedSsOut, p.pid) : [];
      if (ports.length === 0) {
        const lsofOut = await execFileAsync('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-p', p.pid], 2000);
        ports = parseListeningPorts(lsofOut, p.pid);
      }
      candidates.push({
        ...p,
        ports
      });
    }
    return candidates;
  }

  async function fetchLiveQuota() {
    if (cachedPort && cachedToken) {
      try {
        const hit = await tryEndpoint(cachedPort, cachedToken);
        const statusJson = await rpc(hit.port, hit.token, STATUS_PATH, {}, 1200).catch(() => null);
        return {
          isLive: true,
          capturedAtUtc: new Date().toISOString(),
          buckets: hit.buckets,
          availableModels: parseUserStatusModels(statusJson)
        };
      } catch {
        persistCache(null, null);
      }
    }

    const candidates = await discoverCandidates();
    for (const cand of candidates) {
      const portsToTry = [...cand.ports];
      // Mimic antigravity-cockpit: try direct OS-discovered ports first, then fall back to basePort range
      if (cand.basePort) {
        for (let d = 0; d <= 30; d++) {
          const p = cand.basePort + d;
          if (!portsToTry.includes(p)) portsToTry.push(p);
        }
      }
      for (const port of portsToTry) {
        try {
          const hit = await tryEndpoint(port, cand.token);
          persistCache(hit.port, hit.token);
          const statusJson = await rpc(hit.port, hit.token, STATUS_PATH, {}, 1200).catch(() => null);
          return {
            isLive: true,
            capturedAtUtc: new Date().toISOString(),
            buckets: hit.buckets,
            availableModels: parseUserStatusModels(statusJson)
          };
        } catch {
          // Try next candidate port
        }
      }
    }

    return {
      isLive: false,
      capturedAtUtc: new Date().toISOString(),
      buckets: [],
      availableModels: []
    };
  }

  return {
    fetchLiveQuota,
    getCachedConnection: () => ({ port: cachedPort, token: cachedToken })
  };
}

module.exports = {
  QUOTA_PATH,
  STATUS_PATH,
  parseUnixProcessList,
  parseListeningPorts,
  parseQuotaSummaryResponse,
  parseUserStatusModels,
  createQuotaClient
};
