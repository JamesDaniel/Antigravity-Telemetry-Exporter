const { collectConversationTreeIds } = require('../exporters/filter');

/**
 * Default per-1M-token rates (derived from export-example GCP Vertex AI billing rates).
 * Users can override or add prices for any model directly in the webview UI.
 */
const DEFAULT_PRICING_CONFIG = {
  currency: 'EUR',
  models: {
    'gemini-4-neon': {
      input: 2.96373,
      cached: 0.1481865,
      output: 14.81865
    },
    'gemini-3.8-flash': {
      input: 1.481865,
      cached: 0.1481865,
      output: 7.409325
    },
    'gemini-3.5-flash-lite': {
      input: 0.296373,
      cached: 0,
      output: 2.469775
    }
  }
};

function normalizePriceEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const input = entry.input !== undefined && entry.input !== null && entry.input !== '' ? Number(entry.input) : null;
  const cached = entry.cached !== undefined && entry.cached !== null && entry.cached !== '' ? Number(entry.cached) : null;
  const output = entry.output !== undefined && entry.output !== null && entry.output !== '' ? Number(entry.output) : null;

  const hasValidInput = input !== null && Number.isFinite(input) && input >= 0;
  const hasValidCached = cached !== null && Number.isFinite(cached) && cached >= 0;
  const hasValidOutput = output !== null && Number.isFinite(output) && output >= 0;

  if (!hasValidInput && !hasValidCached && !hasValidOutput) return null;
  return {
    input: hasValidInput ? input : 0,
    cached: hasValidCached ? cached : 0,
    output: hasValidOutput ? output : 0
  };
}

const MODEL_VARIANT_SUFFIX_RE = /-(?:tiered-high|low|medium|high|n|default|preview|trial)$/;

function stripModelVariantSuffix(key) {
  let cur = key;
  for (let i = 0; i < 2; i++) {
    const next = cur.replace(MODEL_VARIANT_SUFFIX_RE, '');
    if (next === cur) break;
    cur = next;
  }
  return cur;
}

/**
 * Resolves per-1M-token prices for a telemetry model name from the active pricing config
 * (including variant/effort suffix fallbacks unless explicitly cleared with `null`).
 *
 * @param {string} modelName
 * @param {{ models?: Record<string, { input?: number, cached?: number, output?: number } | null> }} [pricingConfig]
 * @returns {{ input: number, cached: number, output: number } | null}
 */
function resolveModelPrice(modelName, pricingConfig = DEFAULT_PRICING_CONFIG) {
  if (!modelName) return null;
  const key = String(modelName).trim().toLowerCase();
  if (!key || key === 'unknown') return null;

  const models = (pricingConfig && pricingConfig.models) || {};
  if (Object.prototype.hasOwnProperty.call(models, key)) {
    return normalizePriceEntry(models[key]);
  }

  const stripped = stripModelVariantSuffix(key);
  if (stripped !== key && Object.prototype.hasOwnProperty.call(models, stripped)) {
    return normalizePriceEntry(models[stripped]);
  }

  return null;
}

/**
 * Single pass over turns (falling back to session totals for sessions without turns) that
 * builds per-conversation, per-model token usage. O(turns + sessions).
 *
 * @param {any[]} sessions
 * @param {any[]} turns
 * @returns {Map<string, Map<string, { modelName: string, nonCachedInput: number, cachedInput: number, outputTokens: number }>>}
 */
function buildPerConversationUsage(sessions, turns) {
  const perConversation = new Map();
  const conversationsWithTurns = new Set();

  function add(conversationId, modelName, nonCached, cached, output) {
    let byModel = perConversation.get(conversationId);
    if (!byModel) {
      byModel = new Map();
      perConversation.set(conversationId, byModel);
    }
    let agg = byModel.get(modelName);
    if (!agg) {
      agg = { modelName, nonCachedInput: 0, cachedInput: 0, outputTokens: 0 };
      byModel.set(modelName, agg);
    }
    agg.nonCachedInput += nonCached;
    agg.cachedInput += cached;
    agg.outputTokens += output;
  }

  for (const t of turns) {
    if (!t || !t.conversationId) continue;
    conversationsWithTurns.add(t.conversationId);
    add(
      t.conversationId,
      t.modelName || 'unknown',
      Number(t.nonCachedInput) || 0,
      Number(t.cachedInput) || 0,
      Number(t.outputTokens) || 0
    );
  }

  for (const s of sessions) {
    if (!s || !s.conversationId || conversationsWithTurns.has(s.conversationId)) continue;
    add(
      s.conversationId,
      s.modelName || 'unknown',
      Number(s.totalNonCachedInput) || 0,
      Number(s.totalCachedInput) || 0,
      Number(s.totalOutput) || 0
    );
  }

  return perConversation;
}

function rollUpTreeUsage(perConversation, treeIds) {
  const merged = new Map();
  for (const conversationId of treeIds) {
    const byModel = perConversation.get(conversationId);
    if (!byModel) continue;
    for (const [modelName, u] of byModel) {
      let agg = merged.get(modelName);
      if (!agg) {
        agg = { modelName, nonCachedInput: 0, cachedInput: 0, outputTokens: 0 };
        merged.set(modelName, agg);
      }
      agg.nonCachedInput += u.nonCachedInput;
      agg.cachedInput += u.cachedInput;
      agg.outputTokens += u.outputTokens;
    }
  }
  return Array.from(merged.values()).sort((a, b) => a.modelName.localeCompare(b.modelName));
}

/**
 * Aggregates token usage per associated model across a conversation and its spawned subagents.
 *
 * @param {{ sessions?: any[], turns?: any[] }} snapshot
 * @param {string} conversationId
 * @returns {Array<{ modelName: string, nonCachedInput: number, cachedInput: number, outputTokens: number }>}
 */
function aggregateConversationModelUsage(snapshot, conversationId) {
  const sessions = Array.isArray(snapshot && snapshot.sessions) ? snapshot.sessions : [];
  const turns = Array.isArray(snapshot && snapshot.turns) ? snapshot.turns : [];
  if (!conversationId) return [];

  const treeIds = collectConversationTreeIds(sessions, conversationId);
  if (treeIds.size === 0) return [];

  return rollUpTreeUsage(buildPerConversationUsage(sessions, turns), treeIds);
}

/**
 * Same result as calling `aggregateConversationModelUsage` for each root id, but scans the
 * turns only once. Used by the dashboard, which refreshes on every database change.
 *
 * @param {{ sessions?: any[], turns?: any[] }} snapshot
 * @param {string[]} rootConversationIds
 * @returns {Record<string, Array<{ modelName: string, nonCachedInput: number, cachedInput: number, outputTokens: number }>>}
 */
function aggregateUsageForConversations(snapshot, rootConversationIds) {
  const sessions = Array.isArray(snapshot && snapshot.sessions) ? snapshot.sessions : [];
  const turns = Array.isArray(snapshot && snapshot.turns) ? snapshot.turns : [];
  const perConversation = buildPerConversationUsage(sessions, turns);
  const result = {};
  for (const rootId of rootConversationIds || []) {
    if (!rootId) continue;
    const treeIds = collectConversationTreeIds(sessions, rootId);
    result[rootId] = rollUpTreeUsage(perConversation, treeIds);
  }
  return result;
}

/**
 * Estimates cost for a single conversation tree (+ subagents) given per-1M-token model prices.
 *
 * @param {{ sessions?: any[], turns?: any[] }} snapshot
 * @param {string} conversationId
 * @param {{ currency?: string, models?: Record<string, any> }} [pricingConfig]
 */
function computeConversationCost(snapshot, conversationId, pricingConfig = DEFAULT_PRICING_CONFIG) {
  const currency = (pricingConfig && pricingConfig.currency) || DEFAULT_PRICING_CONFIG.currency;
  const usages = aggregateConversationModelUsage(snapshot, conversationId);

  let totalCost = 0;
  let isComplete = usages.length > 0;
  const models = [];

  for (const u of usages) {
    const price = resolveModelPrice(u.modelName, pricingConfig);
    if (!price) {
      isComplete = false;
      models.push({
        modelName: u.modelName,
        priced: false,
        price: null,
        cost: null
      });
      continue;
    }

    const cost =
      (u.nonCachedInput / 1_000_000) * price.input +
      (u.cachedInput / 1_000_000) * price.cached +
      (u.outputTokens / 1_000_000) * price.output;

    totalCost += cost;
    models.push({
      modelName: u.modelName,
      priced: true,
      price,
      cost
    });
  }

  return {
    conversationId: conversationId || '',
    currency,
    totalCost,
    isComplete,
    models
  };
}

module.exports = {
  DEFAULT_PRICING_CONFIG,
  normalizePriceEntry,
  resolveModelPrice,
  aggregateConversationModelUsage,
  aggregateUsageForConversations,
  computeConversationCost
};
