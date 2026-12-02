const test = require('node:test');
const assert = require('node:assert/strict');
const {
  LITELLM_PRICING_URL,
  OPENROUTER_MODELS_URL,
  FRANKFURTER_FX_URL,
  parseLiteLlmPricingJson,
  parseOpenRouterPricingJson,
  parseFrankfurterFxJson,
  fetchRemotePricing,
  fetchRemoteFxRates
} = require('../src/telemetry/remotePricing');

test('parseLiteLlmPricingJson extracts Gemini and Claude per-1M USD prices', () => {
  const models = parseLiteLlmPricingJson({
    sample_spec: { input_cost_per_token: 0.1 },
    'vertex_ai/gemini-2.5-pro': {
      litellm_provider: 'vertex_ai-language-models',
      input_cost_per_token: 0.00000125,
      cache_read_input_token_cost: 0.0000003125,
      output_cost_per_token: 0.00001
    },
    'anthropic/claude-sonnet-4-5': {
      litellm_provider: 'anthropic',
      input_cost_per_token: 0.000003,
      cache_read_input_token_cost: 0.0000003,
      output_cost_per_token: 0.000015
    },
    'openai/gpt-4o': {
      litellm_provider: 'openai',
      input_cost_per_token: 0.0000025,
      output_cost_per_token: 0.00001
    }
  });

  assert.deepEqual(models['gemini-2.5-pro'], {
    input: 1.25,
    cached: 0.3125,
    output: 10
  });
  assert.deepEqual(models['claude-sonnet-4-5'], {
    input: 3,
    cached: 0.3,
    output: 15
  });
  assert.equal(models['gpt-4o'], undefined);
});

test('parseOpenRouterPricingJson extracts Gemini and Claude per-1M USD prices and ignores :free tiers', () => {
  const models = parseOpenRouterPricingJson({
    data: [
      {
        id: 'google/gemini-2.5-flash:free',
        pricing: { prompt: '0', completion: '0' }
      },
      {
        id: 'google/gemini-2.5-flash',
        pricing: { prompt: '0.0000003', input_cache_read: '0.00000003', completion: '0.0000025' }
      },
      {
        id: 'anthropic/claude-opus-4-5',
        pricing: { prompt: '0.000005', input_cache_read: '0.0000005', completion: '0.000025' }
      }
    ]
  });

  assert.deepEqual(models['gemini-2.5-flash'], { input: 0.3, cached: 0.03, output: 2.5 });
  assert.deepEqual(models['claude-opus-4-5'], { input: 5, cached: 0.5, output: 25 });
});

test('fetchRemotePricing uses LiteLLM first and falls back to OpenRouter on failure', async () => {
  const calls = [];
  const res = await fetchRemotePricing({
    fetchJson: async (url) => {
      calls.push(url);
      if (url === LITELLM_PRICING_URL) {
        throw new Error('HTTP 503');
      }
      if (url === OPENROUTER_MODELS_URL) {
        return {
          data: [
            {
              id: 'google/gemini-2.5-pro',
              pricing: { prompt: '0.00000125', completion: '0.00001' }
            }
          ]
        };
      }
      throw new Error(`Unexpected URL: ${url}`);
    }
  });

  assert.deepEqual(calls, [LITELLM_PRICING_URL, OPENROUTER_MODELS_URL]);
  assert.equal(res.currency, 'USD');
  assert.equal(res.sourceName, 'OpenRouter');
  assert.equal(res.sourceUrl, OPENROUTER_MODELS_URL);
  assert.deepEqual(res.models['gemini-2.5-pro'], { input: 1.25, cached: 0, output: 10 });
});

test('parseFrankfurterFxJson and fetchRemoteFxRates parse ECB USD->EUR/GBP rates', async () => {
  const parsed = parseFrankfurterFxJson({
    amount: 1,
    base: 'USD',
    date: '2026-12-02',
    rates: { EUR: 0.9012, GBP: 0.7854 }
  });
  assert.equal(parsed.base, 'USD');
  assert.equal(parsed.date, '2026-12-02');
  assert.equal(parsed.sourceUrl, FRANKFURTER_FX_URL);
  assert.deepEqual(parsed.rates, { USD: 1, EUR: 0.9012, GBP: 0.7854 });

  const fetched = await fetchRemoteFxRates({
    fetchJson: async (url) => {
      assert.equal(url, FRANKFURTER_FX_URL);
      return { base: 'USD', date: '2026-12-02', rates: { EUR: 0.8981, GBP: 0.78 } };
    }
  });
  assert.equal(fetched.rates.EUR, 0.8981);
  assert.equal(fetched.rates.GBP, 0.78);
});
