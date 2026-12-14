const test = require('node:test');
const assert = require('node:assert/strict');
const {
  readVarint,
  safeVarintNumber,
  parseProto,
  decodeGenMetadata,
  decodeSubagentRole,
  decodeInDbWorkspaces
} = require('../src/telemetry/protobuf');

function encodeVarint(val) {
  let v = BigInt(val);
  const bytes = [];
  do {
    let b = Number(v & 0x7fn);
    v >>= 7n;
    if (v > 0n) b |= 0x80;
    bytes.push(b);
  } while (v > 0n);
  return Buffer.from(bytes);
}

function encodeVarintField(tag, val) {
  return Buffer.concat([encodeVarint((BigInt(tag) << 3n) | 0n), encodeVarint(val)]);
}

function encodeLengthField(tag, payload) {
  const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(payload, 'utf8');
  return Buffer.concat([
    encodeVarint((BigInt(tag) << 3n) | 2n),
    encodeVarint(buf.length),
    buf
  ]);
}

test('decodeGenMetadata extracts model, usage tokens, and context window from distinct Tag 9 namespaces', () => {
  const usageMsg = Buffer.concat([
    encodeVarintField(2, 1200),  // nonCachedInput
    encodeVarintField(5, 48000), // cachedInput
    encodeVarintField(3, 650),   // outputTokens
    encodeVarintField(9, 410),   // thinkingTokens
    encodeVarintField(10, 240)   // responseTokens
  ]);
  const ctxInner = Buffer.concat([
    encodeVarintField(1, 51200),  // contextTokens
    encodeVarintField(4, 256000)  // contextCeiling
  ]);
  const ctxMsg = Buffer.concat([
    encodeVarintField(1, 7),
    encodeLengthField(10, ctxInner)
  ]);
  const t1 = Buffer.concat([
    encodeLengthField(19, 'gemini-3.8-flash'),
    encodeLengthField(21, 'Gemini 3.8 Flash (High)'),
    encodeLengthField(4, usageMsg),
    encodeLengthField(9, ctxMsg)
  ]);
  const root = encodeLengthField(1, t1);

  const decoded = decodeGenMetadata(root);
  assert.deepEqual(decoded, {
    modelName: 'gemini-3.8-flash',
    modelDisplayName: 'Gemini 3.8 Flash (High)',
    thinkingLevel: 'High',
    lastStepIndex: null,
    nonCachedInput: 1200,
    cachedInput: 48000,
    outputTokens: 650,
    thinkingTokens: 410,
    responseTokens: 240,
    contextTokens: 51200,
    contextCeiling: 256000
  });
});

test('safeVarintNumber rejects 2^64-1 sentinels and parseProto stops on tag 0 desync', () => {
  const maxUint64 = (1n << 64n) - 1n;
  assert.equal(safeVarintNumber(maxUint64), null);
  assert.equal(safeVarintNumber(42n), 42);

  const validThenTagZero = Buffer.concat([
    encodeVarintField(2, 100),
    Buffer.from([0x00, 0x05]), // tag 0 desync
    encodeVarintField(3, 999)
  ]);
  const parsed = parseProto(validThenTagZero);
  assert.equal(parsed.length, 1);
  assert.deepEqual(parsed[0], { tag: 2, type: 'varint', val: 100 });
});

test('decodeSubagentRole extracts Tag 17 -> Tag 8 -> Tag 2 string', () => {
  const rawSummary = encodeLengthField(
    17,
    encodeLengthField(8, encodeLengthField(2, 'Codebase Researcher'))
  );
  assert.equal(decodeSubagentRole(rawSummary), 'Codebase Researcher');
  assert.equal(decodeSubagentRole(rawSummary.toString('hex')), 'Codebase Researcher');
  assert.equal(decodeSubagentRole(null), '');
});

test('decodeInDbWorkspaces finds file:// URIs inside trajectory_metadata_blob', () => {
  const blob = encodeLengthField(
    1,
    encodeLengthField(7, encodeLengthField(2, 'file:///home/james/Documents/demo'))
  );
  assert.deepEqual(decodeInDbWorkspaces(blob), ['file:///home/james/Documents/demo']);
});

test('readVarint returns null on truncated varint', () => {
  assert.equal(readVarint(Buffer.from([0x80, 0x80]), 0), null);
});
