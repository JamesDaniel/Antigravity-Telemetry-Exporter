/**
 * Minimal, dependency-free binary Protobuf wire decoder for Antigravity local SQLite blobs.
 *
 * Adapted from Antigravity-Telemetry (MIT).
 * Uses BigInt varints to reject 2^64-1 sentinels and stops on illegal field tag 0 (desync guard).
 */

const MAX_SAFE_VARINT = BigInt(Number.MAX_SAFE_INTEGER);

/**
 * Reads an unsigned base-128 varint starting at `offset`.
 *
 * @param {Buffer | Uint8Array} buf
 * @param {number} offset
 * @returns {{ val: bigint, nextOffset: number } | null}
 */
function readVarint(buf, offset) {
  let res = 0n;
  let shift = 0n;
  let cur = offset;
  while (cur < buf.length) {
    const b = BigInt(buf[cur]);
    cur++;
    res |= (b & 0x7fn) << shift;
    shift += 7n;
    if ((b & 0x80n) === 0n) {
      return { val: res, nextOffset: cur };
    }
    if (shift > 70n) return null;
  }
  return null;
}

/**
 * Safely converts a BigInt varint to a JS number, returning null for sentinels > MAX_SAFE_INTEGER.
 *
 * @param {bigint} val
 * @returns {number | null}
 */
function safeVarintNumber(val) {
  if (typeof val !== 'bigint' || val < 0n || val > MAX_SAFE_VARINT) return null;
  return Number(val);
}

/**
 * Decodes a length-delimited buffer as a printable ASCII/UTF-8 string if valid, otherwise null.
 *
 * @param {Buffer} buf
 * @returns {string | null}
 */
function asPrintableString(buf) {
  if (!buf || buf.length === 0 || buf.length > 512) return null;
  const text = buf.toString('utf8');
  if (!/^[\t\n\r\x20-\x7E]*$/.test(text)) return null;
  if (Buffer.byteLength(text, 'utf8') !== buf.length) return null;
  return text;
}

/**
 * Recursively decodes a protobuf wire buffer into tagged field records.
 *
 * @param {Buffer | Uint8Array} input
 * @returns {Array<{ tag: number, type: string, val?: any }>}
 */
function parseProto(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  let offset = 0;
  const result = [];

  while (offset < buf.length) {
    const key = readVarint(buf, offset);
    if (!key) break;
    offset = key.nextOffset;

    const tag = safeVarintNumber(key.val >> 3n);
    const wireType = Number(key.val & 7n);
    if (!tag) break;

    if (wireType === 0) {
      const v = readVarint(buf, offset);
      if (!v) break;
      offset = v.nextOffset;
      result.push({ tag, type: 'varint', val: safeVarintNumber(v.val) });
    } else if (wireType === 1) {
      if (offset + 8 > buf.length) break;
      const v = buf.readBigUInt64LE(offset);
      offset += 8;
      result.push({ tag, type: 'fixed64', val: v.toString() });
    } else if (wireType === 2) {
      const lenObj = readVarint(buf, offset);
      if (!lenObj) break;
      offset = lenObj.nextOffset;
      const len = safeVarintNumber(lenObj.val);
      if (len === null || offset + len > buf.length) break;
      const subBuf = buf.subarray(offset, offset + len);
      offset += len;

      const text = asPrintableString(subBuf);
      if (text !== null) {
        result.push({ tag, type: 'string', val: text });
      } else {
        try {
          const subParsed = parseProto(subBuf);
          if (subParsed.length > 0) {
            result.push({ tag, type: 'message', val: subParsed });
          } else {
            result.push({ tag, type: 'bytes', val: subBuf });
          }
        } catch {
          result.push({ tag, type: 'bytes', val: subBuf });
        }
      }
    } else if (wireType === 5) {
      if (offset + 4 > buf.length) break;
      offset += 4;
    } else {
      break;
    }
  }

  return result;
}

function numField(fieldMap, tag) {
  const v = fieldMap[tag];
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

/**
 * Decodes a `gen_metadata.data` protobuf blob into per-turn model, token, and context fields.
 *
 * Schema:
 * - Tag 1 -> Tag 19 (string): modelName
 * - Tag 1 -> Tag 21 (string): modelDisplayName (e.g. "Gemini 4 Hydrogen (Low)")
 * - Tag 1 -> Tag 4 (usage): 2=nonCachedInput, 5=cachedInput, 3=output, 9=thinking, 10=response
 * - Tag 1 -> Tag 9 -> Tag 10 (context): 1=contextTokens, 4=contextCeiling
 *
 * @param {Buffer | Uint8Array} buf
 */
function parseThinkingLevel(displayName) {
  if (!displayName || typeof displayName !== 'string') return '';
  const m = displayName.match(/\(([^()]+)\)\s*$/);
  return m ? m[1].trim() : '';
}

function decodeGenMetadata(buf) {
  if (!buf || buf.length === 0) return null;
  const parsed = parseProto(buf);
  const t1 = parsed.find((f) => f.tag === 1 && f.type === 'message');
  if (!t1) return null;

  const modelField = t1.val.find((f) => f.tag === 19 && f.type === 'string');
  const modelName = modelField && modelField.val ? modelField.val : null;

  const displayField = t1.val.find((f) => f.tag === 21 && f.type === 'string');
  const modelDisplayName = displayField && displayField.val ? displayField.val : '';
  const thinkingLevel = parseThinkingLevel(modelDisplayName);

  let lastStepIndex = null;
  for (const f of t1.val) {
    if (f.tag !== 20 || f.type !== 'message' || !Array.isArray(f.val)) continue;
    const kField = f.val.find((x) => x.tag === 1 && x.type === 'string');
    if (kField && kField.val === 'last_step_index') {
      const vField = f.val.find((x) => x.tag === 2 && x.type === 'string');
      const parsedIdx = vField && vField.val !== undefined ? Number(vField.val) : NaN;
      if (Number.isInteger(parsedIdx) && parsedIdx >= 0) {
        lastStepIndex = parsedIdx;
      }
      break;
    }
  }

  const t4 = t1.val.find((f) => f.tag === 4 && f.type === 'message');
  if (!t4) return null;

  const usageMap = {};
  for (const f of t4.val) {
    usageMap[f.tag] = f.val;
  }

  const nonCachedInput = numField(usageMap, 2);
  const cachedInput = numField(usageMap, 5);
  const outputTokens = numField(usageMap, 3);
  const thinkingTokens = numField(usageMap, 9);
  const responseTokens = numField(usageMap, 10);

  let contextTokens = null;
  let contextCeiling = null;
  const t9 = t1.val.find((f) => f.tag === 9 && f.type === 'message');
  if (t9) {
    const t10 = t9.val.find((f) => f.tag === 10 && f.type === 'message');
    if (t10) {
      const ctxMap = {};
      for (const f of t10.val) {
        ctxMap[f.tag] = f.val;
      }
      if (typeof ctxMap[1] === 'number' && Number.isFinite(ctxMap[1])) {
        contextTokens = ctxMap[1];
      }
      if (typeof ctxMap[4] === 'number' && Number.isFinite(ctxMap[4])) {
        contextCeiling = ctxMap[4];
      }
    }
  }

  return {
    modelName,
    modelDisplayName,
    thinkingLevel,
    lastStepIndex,
    nonCachedInput,
    cachedInput,
    outputTokens,
    thinkingTokens,
    responseTokens,
    contextTokens,
    contextCeiling
  };
}

/**
 * Extracts a subagent role string from `conversation_summaries.raw_summary` (Tag 17 -> Tag 8 -> Tag 2).
 *
 * @param {Buffer | Uint8Array | string | null} rawSummary
 * @returns {string}
 */
function decodeSubagentRole(rawSummary) {
  if (!rawSummary) return '';
  const buf = typeof rawSummary === 'string'
    ? Buffer.from(rawSummary, 'hex')
    : Buffer.from(rawSummary);
  if (buf.length === 0) return '';

  const findTag = (start, limit, targetTag) => {
    let offset = start;
    while (offset < limit) {
      const key = readVarint(buf, offset);
      if (!key) break;
      offset = key.nextOffset;
      const fNum = safeVarintNumber(key.val >> 3n);
      const wType = Number(key.val & 7n);
      if (!fNum) break;
      if (wType === 0) {
        const v0 = readVarint(buf, offset);
        if (!v0) break;
        offset = v0.nextOffset;
      } else if (wType === 2) {
        const lenObj = readVarint(buf, offset);
        if (!lenObj) break;
        offset = lenObj.nextOffset;
        const len = safeVarintNumber(lenObj.val);
        if (len === null || offset + len > limit) break;
        const fieldStart = offset;
        const fieldEnd = offset + len;
        if (fNum === targetTag) return { start: fieldStart, end: fieldEnd };
        offset = fieldEnd;
      } else if (wType === 1) {
        if (offset + 8 > limit) break;
        offset += 8;
      } else if (wType === 5) {
        if (offset + 4 > limit) break;
        offset += 4;
      } else {
        break;
      }
    }
    return null;
  };

  try {
    const t17 = findTag(0, buf.length, 17);
    if (!t17) return '';
    const t8 = findTag(t17.start, t17.end, 8);
    if (!t8) return '';
    const t2 = findTag(t8.start, t8.end, 2);
    if (!t2) return '';
    return buf.subarray(t2.start, t2.end).toString('utf8').trim();
  } catch {
    return '';
  }
}

/**
 * Extracts `file://` workspace URIs from `trajectory_metadata_blob.data` (in-DB fallback).
 *
 * @param {Buffer | Uint8Array | null} blob
 * @returns {string[]}
 */
function decodeInDbWorkspaces(blob) {
  if (!blob || blob.length === 0) return [];
  const parsed = parseProto(blob);
  const uris = [];
  const walk = (fields) => {
    for (const f of fields) {
      if (f.type === 'string' && typeof f.val === 'string' && f.val.startsWith('file://')) {
        if (!uris.includes(f.val)) uris.push(f.val);
      } else if (f.type === 'bytes' && Buffer.isBuffer(f.val)) {
        const asUtf8 = f.val.toString('utf8');
        if (asUtf8.startsWith('file://') && !uris.includes(asUtf8)) uris.push(asUtf8);
      } else if (f.type === 'message' && Array.isArray(f.val)) {
        walk(f.val);
      }
    }
  };
  walk(parsed);
  return uris;
}

module.exports = {
  readVarint,
  safeVarintNumber,
  asPrintableString,
  parseProto,
  decodeGenMetadata,
  decodeSubagentRole,
  decodeInDbWorkspaces
};
