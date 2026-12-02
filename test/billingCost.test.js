const test = require('node:test');
const assert = require('node:assert/strict');
const {
  DEFAULT_PRICING_CONFIG,
  resolveModelPrice,
  aggregateConversationModelUsage,
  aggregateUsageForConversations,
  computeConversationCost
} = require('../src/telemetry/billingCost');

test('aggregateUsageForConversations matches per-conversation aggregation (incl. session-total fallback and subagents)', () => {
  const snapshot = {
    sessions: [
      { conversationId: 'a', parentConversationId: '', nestingDepth: 0, modelName: 'gemini-4-neon' },
      { conversationId: 'a-sub', parentConversationId: 'a', nestingDepth: 1, modelName: 'gemini-3.8-flash', totalNonCachedInput: 70, totalCachedInput: 80, totalOutput: 9 },
      { conversationId: 'b', parentConversationId: '', nestingDepth: 0, modelName: 'gemini-3.8-flash', totalNonCachedInput: 5, totalCachedInput: 6, totalOutput: 7 }
    ],
    turns: [
      { conversationId: 'a', modelName: 'gemini-4-neon', nonCachedInput: 10, cachedInput: 20, outputTokens: 3 },
      { conversationId: 'a', modelName: 'gemini-3.8-flash-n', nonCachedInput: 1, cachedInput: 2, outputTokens: 3 }
    ]
  };

  const all = aggregateUsageForConversations(snapshot, ['a', 'b']);
  assert.deepEqual(all.a, aggregateConversationModelUsage(snapshot, 'a'));
  assert.deepEqual(all.b, aggregateConversationModelUsage(snapshot, 'b'));
  // 'a-sub' has no turns, so its session totals are folded into root 'a'
  const flash = all.a.find((u) => u.modelName === 'gemini-3.8-flash');
  assert.deepEqual(flash, { modelName: 'gemini-3.8-flash', nonCachedInput: 70, cachedInput: 80, outputTokens: 9 });
  assert.deepEqual(all.b, [{ modelName: 'gemini-3.8-flash', nonCachedInput: 5, cachedInput: 6, outputTokens: 7 }]);
});

test('resolveModelPrice resolves exact, variant-suffix, and custom override model prices', () => {
  assert.deepEqual(resolveModelPrice('gemini-4-neon', DEFAULT_PRICING_CONFIG), {
    input: 2.96373,
    cached: 0.1481865,
    output: 14.81865
  });
  assert.deepEqual(resolveModelPrice('gemini-3.8-flash-n', DEFAULT_PRICING_CONFIG), {
    input: 1.481865,
    cached: 0.1481865,
    output: 7.409325
  });
  assert.equal(resolveModelPrice('gemini-4-hydrogen', DEFAULT_PRICING_CONFIG), null);
  assert.equal(resolveModelPrice('gemini-4-neon', { models: { 'gemini-4-neon': null } }), null);
  assert.equal(resolveModelPrice('gemini-3.8-flash-n', { models: { 'gemini-3.8-flash-n': null, 'gemini-3.8-flash': { input: 1, cached: 0.1, output: 5 } } }), null);

  const customConfig = {
    currency: 'USD',
    models: {
      'gemini-4-hydrogen': { input: 3.5, cached: 0.35, output: 17.5 }
    }
  };
  assert.deepEqual(resolveModelPrice('gemini-4-hydrogen', customConfig), {
    input: 3.5,
    cached: 0.35,
    output: 17.5
  });
});

test('aggregateConversationModelUsage and computeConversationCost roll up subagents and per-turn model switches', () => {
  const snapshot = {
    sessions: [
      { conversationId: 'root-1', parentConversationId: '', nestingDepth: 0, modelName: 'gemini-4-neon' },
      { conversationId: 'sub-1', parentConversationId: 'root-1', nestingDepth: 1, modelName: 'gemini-4-hydrogen-tiered-high' }
    ],
    turns: [
      {
        conversationId: 'root-1',
        turnIdx: 0,
        modelName: 'gemini-4-neon',
        nonCachedInput: 100_000,
        cachedInput: 500_000,
        outputTokens: 10_000
      },
      {
        conversationId: 'root-1',
        turnIdx: 1,
        modelName: 'gemini-3.8-flash-n',
        nonCachedInput: 200_000,
        cachedInput: 0,
        outputTokens: 20_000
      },
      {
        conversationId: 'sub-1',
        turnIdx: 0,
        modelName: 'gemini-4-hydrogen-tiered-high',
        nonCachedInput: 50_000,
        cachedInput: 10_000,
        outputTokens: 5_000
      }
    ]
  };

  const usages = aggregateConversationModelUsage(snapshot, 'root-1');
  assert.equal(usages.length, 3);

  const partial = computeConversationCost(snapshot, 'root-1', DEFAULT_PRICING_CONFIG);
  assert.equal(partial.currency, 'EUR');
  assert.equal(partial.isComplete, false);
  assert.equal(partial.models.length, 3);

  const expectedNeon = (100_000 / 1e6) * 2.96373 + (500_000 / 1e6) * 0.1481865 + (10_000 / 1e6) * 14.81865;
  const expectedFlash = (200_000 / 1e6) * 1.481865 + (20_000 / 1e6) * 7.409325;
  assert.ok(Math.abs(partial.totalCost - (expectedNeon + expectedFlash)) < 1e-9);

  const withCustom = computeConversationCost(snapshot, 'root-1', {
    currency: 'EUR',
    models: {
      ...DEFAULT_PRICING_CONFIG.models,
      'gemini-4-hydrogen-tiered-high': { input: 2, cached: 0.2, output: 10 }
    }
  });
  assert.equal(withCustom.isComplete, true);
  const expectedHydrogen = (50_000 / 1e6) * 2 + (10_000 / 1e6) * 0.2 + (5_000 / 1e6) * 10;
  assert.ok(Math.abs(withCustom.totalCost - (expectedNeon + expectedFlash + expectedHydrogen)) < 1e-9);
});
