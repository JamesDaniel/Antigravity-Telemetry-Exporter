const https = require('https');

const LITELLM_PRICING_URL =
  'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json';
const OPENROUTER_MODELS_URL = 'https://openrouter.ai/api/v1/models';
const FRANKFURTER_FX_URL = 'https://api.frankfurter.dev/v1/latest?base=USD&symbols=EUR,GBP';
const REQUEST_TIMEOUT_MS = 10000;

const MAX_REDIRECTS = 3;

function roundPrice(perToken) {
  const num = Number(perToken);
  if (!Number.isFinite(num) || num < 0) return null;
  return Number((num * 1_000_000).toFixed(6));
}

function normalizeRemoteModelKey(rawId) {
  let key = String(rawId || '').trim().toLowerCase();
  if (!key || key === 'sample_spec') return '';
  if (key.endsWith(':free') || key.includes('-batch')) return '';
  key = key.replace(/^(?:vertex_ai\/|vertex_ai_beta\/|google\/|gemini\/|anthropic\/|bedrock\/|openrouter\/)/, '');
  key = key.replace(/:extended$/, '');
  return key;
}

function isRelevantModelKey(key) {
  return key.startsWith('gemini-') || key.startsWith('claude-');
}

/**
 * Extracts Gemini & Claude per-1M-token USD prices from LiteLLM's
 * `model_prices_and_context_window.json`.
 *
 * @param {Record<string, any>} data
 * @returns {Record<string, { input: number, cached: number, output: number }>}
 */
function parseLiteLlmPricingJson(data) {
  if (!data || typeof data !== 'object') return {};
  const models = {};

  for (const [rawKey, entry] of Object.entries(data)) {
    if (!entry || typeof entry !== 'object') continue;
    const key = normalizeRemoteModelKey(rawKey);
    if (!key || !isRelevantModelKey(key)) continue;

    const input = roundPrice(entry.input_cost_per_token);
    const output = roundPrice(entry.output_cost_per_token);
    if (input === null && output === null) continue;

    const cached = roundPrice(entry.cache_read_input_token_cost);
    const provider = String(entry.litellm_provider || '').toLowerCase();
    const isDirect = !rawKey.includes('/') || provider.startsWith('vertex_ai') || provider === 'anthropic' || provider === 'gemini';

    if (!models[key] || isDirect) {
      models[key] = {
        input: input ?? 0,
        cached: cached ?? 0,
        output: output ?? 0
      };
    }
  }

  return models;
}

/**
 * Extracts Gemini & Claude per-1M-token USD prices from OpenRouter's public `/api/v1/models` JSON.
 *
 * @param {{ data?: any[] }} payload
 * @returns {Record<string, { input: number, cached: number, output: number }>}
 */
function parseOpenRouterPricingJson(payload) {
  const list = Array.isArray(payload && payload.data) ? payload.data : [];
  const models = {};

  for (const item of list) {
    if (!item || !item.id || !item.pricing) continue;
    const key = normalizeRemoteModelKey(item.id);
    if (!key || !isRelevantModelKey(key)) continue;

    const input = roundPrice(item.pricing.prompt);
    const output = roundPrice(item.pricing.completion);
    if (input === null && output === null) continue;

    const cached = roundPrice(item.pricing.input_cache_read);
    if (!models[key]) {
      models[key] = {
        input: input ?? 0,
        cached: cached ?? 0,
        output: output ?? 0
      };
    }
  }

  return models;
}

function defaultFetchJson(url, redirectsLeft = MAX_REDIRECTS) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        headers: { 'User-Agent': 'antigravity-telemetry-exporter' },
        timeout: REQUEST_TIMEOUT_MS
      },
      (res) => {
        const status = res.statusCode || 0;
        if ([301, 302, 303, 307, 308].includes(status) && res.headers && res.headers.location) {
          res.resume();
          if (redirectsLeft <= 0) {
            reject(new Error('Too many redirects'));
            return;
          }
          let nextUrl;
          try {
            nextUrl = new URL(res.headers.location, url).toString();
          } catch {
            reject(new Error(`Invalid redirect URL: ${res.headers.location}`));
            return;
          }
          if (!nextUrl.startsWith('https://')) {
            reject(new Error('Refusing non-HTTPS redirect'));
            return;
          }
          defaultFetchJson(nextUrl, redirectsLeft - 1).then(resolve, reject);
          return;
        }
        if (status < 200 || status >= 300) {
          res.resume();
          reject(new Error(`HTTP ${status}`));
          return;
        }
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          } catch (err) {
            reject(new Error(`Invalid JSON response: ${err.message}`));
          }
        });
      }
    );
    req.on('timeout', () => {
      req.destroy(new Error('Request timed out'));
    });
    req.on('error', reject);
  });
}

/**
 * Fetches free public per-1M-token USD prices without any API key, trying LiteLLM's
 * GitHub pricing JSON first and falling back to OpenRouter's public models endpoint.
 *
 * @param {{ fetchJson?: (url: string) => Promise<any> }} [options]
 */
async function fetchRemotePricing(options = {}) {
  const fetchJson = options.fetchJson || defaultFetchJson;
  const errors = [];

  try {
    const raw = await fetchJson(LITELLM_PRICING_URL);
    const models = parseLiteLlmPricingJson(raw);
    if (Object.keys(models).length > 0) {
      return {
        currency: 'USD',
        sourceName: 'LiteLLM (GitHub)',
        sourceUrl: LITELLM_PRICING_URL,
        fetchedAtUtc: new Date().toISOString(),
        models
      };
    }
    errors.push('LiteLLM returned no matching models');
  } catch (err) {
    errors.push(`LiteLLM: ${err && err.message ? err.message : String(err)}`);
  }

  try {
    const raw = await fetchJson(OPENROUTER_MODELS_URL);
    const models = parseOpenRouterPricingJson(raw);
    if (Object.keys(models).length > 0) {
      return {
        currency: 'USD',
        sourceName: 'OpenRouter',
        sourceUrl: OPENROUTER_MODELS_URL,
        fetchedAtUtc: new Date().toISOString(),
        models
      };
    }
    errors.push('OpenRouter returned no matching models');
  } catch (err) {
    errors.push(`OpenRouter: ${err && err.message ? err.message : String(err)}`);
  }

  throw new Error(`Could not fetch remote model prices (${errors.join('; ')})`);
}

/**
 * Parses Frankfurter / ECB latest FX response (`USD -> EUR, GBP`).
 *
 * @param {{ base?: string, date?: string, rates?: Record<string, number> }} data
 */
function parseFrankfurterFxJson(data) {
  const rates = data && data.rates;
  const eur = rates ? Number(rates.EUR) : NaN;
  const gbp = rates ? Number(rates.GBP) : NaN;
  if (!Number.isFinite(eur) || eur <= 0 || !Number.isFinite(gbp) || gbp <= 0) {
    throw new Error('FX response missing valid EUR/GBP rates');
  }
  return {
    base: 'USD',
    date: (data && data.date) || '',
    sourceName: 'ECB (Frankfurter)',
    sourceUrl: FRANKFURTER_FX_URL,
    rates: {
      USD: 1,
      EUR: eur,
      GBP: gbp
    }
  };
}

/**
 * Fetches free institutional ECB reference FX rates (`USD -> EUR, GBP`) with no API key.
 *
 * @param {{ fetchJson?: (url: string) => Promise<any> }} [options]
 */
async function fetchRemoteFxRates(options = {}) {
  const fetchJson = options.fetchJson || defaultFetchJson;
  const raw = await fetchJson(FRANKFURTER_FX_URL);
  return parseFrankfurterFxJson(raw);
}

module.exports = {
  LITELLM_PRICING_URL,
  OPENROUTER_MODELS_URL,
  FRANKFURTER_FX_URL,
  parseLiteLlmPricingJson,
  parseOpenRouterPricingJson,
  parseFrankfurterFxJson,
  fetchRemotePricing,
  fetchRemoteFxRates
};
