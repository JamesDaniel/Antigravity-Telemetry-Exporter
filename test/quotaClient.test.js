const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  QUOTA_PATH,
  STATUS_PATH,
  parseUnixProcessList,
  parseListeningPorts,
  parseQuotaSummaryResponse,
  parseUserStatusModels,
  createQuotaClient
} = require('../src/telemetry/quotaClient');
const { createQuotaStore } = require('../src/telemetry/quotaStore');

test('parseUnixProcessList and parseListeningPorts handle IPv4, IPv6 [::1], and lsof output', () => {
  const psOut = [
    ' 1234 /opt/antigravity/language_server --csrf_token=tok-abc-123 --extension_server_port 42100',
    ' 5678 grep language_server'
  ].join('\n');

  const procs = parseUnixProcessList(psOut);
  assert.equal(procs.length, 1);
  assert.equal(procs[0].pid, '1234');
  assert.equal(procs[0].token, 'tok-abc-123');
  assert.equal(procs[0].basePort, 42100);

  const ssOut = [
    'tcp LISTEN 0 128 127.0.0.1:42101 0.0.0.0:* users:(("language_server",pid=1234,fd=9))',
    'tcp LISTEN 0 128 [::1]:42102 [::]:* users:(("language_server",pid=1234,fd=10))',
    'tcp LISTEN 0 128 127.0.0.1:49999 0.0.0.0:* users:(("other",pid=12345,fd=11))'
  ].join('\n');

  assert.deepEqual(parseListeningPorts(ssOut, '1234'), [42101, 42102]);

  const edgeSsOut = [
    'tcp LISTEN 0 128 ::1:42103 :::* users:(("language_server",pid=1234,fd=12))',
    'tcp LISTEN 0 128 127.0.0.1%lo:42104 0.0.0.0:* users:(("language_server",pid=1234,fd=13))'
  ].join('\n');
  assert.deepEqual(parseListeningPorts(edgeSsOut, '1234'), [42103, 42104]);
});

test('parseQuotaSummaryResponse and parseUserStatusModels normalize RPC payloads', () => {
  const buckets = parseQuotaSummaryResponse(
    {
      response: {
        groups: [
          {
            displayName: 'Gemini Models',
            buckets: [
              { window: 'weekly', remainingFraction: 0.76, resetTime: '2026-12-05T00:00:00Z' },
              { window: '5h', remainingFraction: 1, resetTime: '2026-11-28T23:00:00Z' }
            ]
          },
          {
            displayName: 'Claude / Partner',
            buckets: [{ window: '5h', remainingFraction: 0.5, resetTime: '2026-11-28T22:00:00Z' }]
          }
        ]
      }
    },
    '2026-11-28T19:00:00.000Z'
  );

  assert.equal(buckets.length, 3);
  assert.equal(buckets[0].pool, 'gemini');
  assert.equal(buckets[0].remainingPct, 76);
  assert.equal(buckets[2].pool, 'claude');

  const topLevelBuckets = parseQuotaSummaryResponse({
    groups: [{ displayName: 'Gemini', buckets: [{ window: '5h', remainingFraction: 0.9, resetTime: 'not-a-date' }] }]
  });
  assert.equal(topLevelBuckets.length, 1);
  assert.equal(topLevelBuckets[0].remainingPct, 90);
  assert.equal(topLevelBuckets[0].resetTimeUtc, '');

  const models = parseUserStatusModels({
    userStatus: {
      cascadeModelConfigData: {
        clientModelConfigs: [{ label: 'Gemini 3.8 Flash' }, { label: 'Claude Sonnet 5.5' }]
      }
    }
  });
  assert.deepEqual(models, ['Gemini 3.8 Flash', 'Claude Sonnet 5.5']);
});

test('createQuotaClient restores cachedPort/cachedToken from globalState and queries RPC', async () => {
  const stateMap = new Map([
    ['antigravityTelemetryExporter.cachedPort', 42101],
    ['antigravityTelemetryExporter.cachedToken', 'secret-token']
  ]);
  const globalState = {
    get: (k) => stateMap.get(k),
    update: (k, v) => stateMap.set(k, v)
  };

  const client = createQuotaClient({
    globalState,
    rpc: async (port, token, endpointPath) => {
      assert.equal(port, 42101);
      assert.equal(token, 'secret-token');
      if (endpointPath === QUOTA_PATH) {
        return {
          response: {
            groups: [{ displayName: 'Gemini', buckets: [{ window: '5h', remainingFraction: 0.88 }] }]
          }
        };
      }
      if (endpointPath === STATUS_PATH) {
        return {
          userStatus: { cascadeModelConfigData: { clientModelConfigs: [{ label: 'Gemini 3.8 Flash' }] } }
        };
      }
      throw new Error('Unexpected path');
    }
  });

  const res = await client.fetchLiveQuota();
  assert.equal(res.isLive, true);
  assert.equal(res.buckets.length, 1);
  assert.equal(res.buckets[0].remainingPct, 88);
  assert.deepEqual(res.availableModels, ['Gemini 3.8 Flash']);
});

test('createQuotaStore deduplicates unchanged buckets and reloads persisted history', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-quota-store-'));
  try {
    const store = createQuotaStore(dir);
    const sample = [
      { capturedAtUtc: '2026-11-28T19:00:00.000Z', pool: 'gemini', window: '5h', remainingPct: 90, resetTimeUtc: '2026-11-28T23:00:00.000Z' }
    ];
    assert.equal(store.recordBuckets(sample), 1);
    assert.equal(store.recordBuckets(sample), 0); // unchanged

    const changed = [{ ...sample[0], capturedAtUtc: '2026-11-28T19:05:00.000Z', remainingPct: 85 }];
    assert.equal(store.recordBuckets(changed), 1);

    const reloaded = createQuotaStore(dir);
    assert.equal(reloaded.loadAll().length, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
