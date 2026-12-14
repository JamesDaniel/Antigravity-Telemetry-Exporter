(function () {
  const vscode = acquireVsCodeApi();

  let state = {
    collectedAtUtc: '',
    hasFullHistory: false,
    topLevelSessions: [],
    conversationUsage: {},
    conversationInsights: {},
    pricingConfig: { currency: 'EUR', models: {} },
    roots: [],
    settings: {
      enabled: true,
      dataSource: 'auto',
      exportFormat: 'csv',
      exportDirectory: ''
    },
    selectedExportDir: ''
  };
  let savePricingTimer = null;
  const selectedConversationIds = new Set();
  let focusedConversationId = null;
  let visibleSessionIds = [];

  const els = {
    liveBadge: document.getElementById('liveBadge'),
    liveBadgeText: document.getElementById('liveBadgeText'),
    headerSub: document.getElementById('headerSub'),
    sourceSelect: document.getElementById('sourceSelect'),
    loadAllBtn: document.getElementById('loadAllBtn'),
    loadAllBtnText: document.getElementById('loadAllBtnText'),
    refreshBtn: document.getElementById('refreshBtn'),
    refreshBtnText: document.getElementById('refreshBtnText'),
    exportDate: document.getElementById('exportDate'),
    todayDateBtn: document.getElementById('todayDateBtn'),
    clearDateBtn: document.getElementById('clearDateBtn'),
    selectedSummary: document.getElementById('selectedSummary'),
    clearSelectedBtn: document.getElementById('clearSelectedBtn'),
    focusedConvLabel: document.getElementById('focusedConvLabel'),
    focusedCostControls: document.getElementById('focusedCostControls'),
    conversationCostBox: document.getElementById('conversationCostBox'),
    currencySelect: document.getElementById('currencySelect'),
    convTotalCost: document.getElementById('convTotalCost'),
    convModelsTbody: document.getElementById('convModelsTbody'),
    pricingStatusText: document.getElementById('pricingStatusText'),
    fxStatusText: document.getElementById('fxStatusText'),
    fetchRemotePricesBtn: document.getElementById('fetchRemotePricesBtn'),
    fetchFxBtn: document.getElementById('fetchFxBtn'),
    resetPricingBtn: document.getElementById('resetPricingBtn'),
    insightsSubtitle: document.getElementById('insightsSubtitle'),
    insightsBox: document.getElementById('insightsBox'),
    insightCallsLabel: document.getElementById('insightCallsLabel'),
    insightPromptCalls: document.getElementById('insightPromptCalls'),
    insightPromptTokens: document.getElementById('insightPromptTokens'),
    insightPromptCache: document.getElementById('insightPromptCache'),
    insightPromptCacheSub: document.getElementById('insightPromptCacheSub'),
    insightPromptModel: document.getElementById('insightPromptModel'),
    insightPromptThinking: document.getElementById('insightPromptThinking'),
    insightPromptCost: document.getElementById('insightPromptCost'),
    insightPromptCostSub: document.getElementById('insightPromptCostSub'),
    insightSessionPrompts: document.getElementById('insightSessionPrompts'),
    insightSessionContext: document.getElementById('insightSessionContext'),
    insightSessionCache: document.getElementById('insightSessionCache'),
    exportFormat: document.getElementById('exportFormat'),
    exportDirValue: document.getElementById('exportDirValue'),
    browseDirBtn: document.getElementById('browseDirBtn'),
    exportBtn: document.getElementById('exportBtn'),
    exportFeedback: document.getElementById('exportFeedback'),
    sessionsCountLabel: document.getElementById('sessionsCountLabel'),
    sessionFilterInput: document.getElementById('sessionFilterInput'),
    selectAllSessions: document.getElementById('selectAllSessions'),
    sessionsTbody: document.getElementById('sessionsTbody')
  };

  function formatRelativeTime(iso) {
    if (!iso) return '--';
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms)) return '--';
    const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
    if (diffSec < 60) return `${diffSec}s ago`;
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin}m ago`;
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return `${diffHr}h ago`;
    const diffDay = Math.floor(diffHr / 24);
    if (diffDay < 30) return `${diffDay}d ago`;
    return new Date(ms).toLocaleDateString();
  }

  function renderHeader() {
    const enabled = state.settings.enabled !== false;
    els.liveBadge.classList.toggle('offline', !enabled);
    els.liveBadgeText.textContent = enabled ? 'Live' : 'Disabled';

    if (els.sourceSelect.value !== state.settings.dataSource) {
      els.sourceSelect.value = state.settings.dataSource || 'auto';
    }

    const rootsLabel = state.roots.length > 0
      ? state.roots.map((r) => r.id.toUpperCase()).join(' + ')
      : 'None';
    const scopeLabel = state.hasFullHistory ? 'All data loaded' : 'Recent only';
    els.headerSub.textContent = `Roots: ${rootsLabel} · Updated ${formatRelativeTime(state.collectedAtUtc)} · ${scopeLabel}`;

    els.loadAllBtn.disabled = Boolean(state.hasFullHistory);
    els.loadAllBtnText.textContent = state.hasFullHistory ? 'All Data Loaded' : 'Load All Data';
  }

  function getFilteredSessions() {
    const query = (els.sessionFilterInput.value || '').trim().toLowerCase();
    const dayBounds = getLocalDayBoundsUtc(els.exportDate.value);
    const startMs = dayBounds ? Date.parse(dayBounds.sinceUtc) : null;
    const endMs = dayBounds ? Date.parse(dayBounds.untilUtc) : null;

    return state.topLevelSessions.filter((s) => {
      if (startMs !== null && endMs !== null) {
        const modMs = Date.parse(s.lastModifiedUtc);
        if (!Number.isFinite(modMs) || modMs < startMs || modMs > endMs) {
          return false;
        }
      }
      if (!query) return true;
      const hay = `${s.title || ''} ${s.conversationId} ${s.workspace || ''} ${s.modelName || ''}`.toLowerCase();
      return hay.includes(query);
    });
  }

  function syncSelectionUI() {
    const count = selectedConversationIds.size;
    els.selectedSummary.textContent = `${count} selected`;
    els.clearSelectedBtn.disabled = count === 0;
    if (!els.exportBtn.disabled) {
      els.exportBtn.textContent = count > 0 ? `Export Selected (${count})` : 'Export Selected';
    }
    syncSelectAllCheckbox();
  }

  function getFocusedUsages() {
    if (!focusedConversationId) return [];
    return (state.conversationUsage && state.conversationUsage[focusedConversationId]) || [];
  }

  function syncSelectAllCheckbox() {
    if (!els.selectAllSessions) return;
    if (visibleSessionIds.length === 0) {
      els.selectAllSessions.checked = false;
      els.selectAllSessions.indeterminate = false;
      return;
    }
    let checkedCount = 0;
    for (const id of visibleSessionIds) {
      if (selectedConversationIds.has(id)) checkedCount++;
    }
    els.selectAllSessions.checked = checkedCount === visibleSessionIds.length;
    els.selectAllSessions.indeterminate = checkedCount > 0 && checkedCount < visibleSessionIds.length;
  }

  function renderExportControls() {
    const dir = state.selectedExportDir || state.settings.exportDirectory || '';
    els.exportDirValue.textContent = dir || 'Prompt on export';
    els.exportDirValue.title = dir || 'Click Browse... or export to choose a folder';
    syncSelectionUI();
  }

  function renderSessionsTable() {
    const list = getFilteredSessions();
    const visible = list.slice(0, 100);
    visibleSessionIds = visible.map((s) => s.conversationId);

    els.sessionsCountLabel.textContent = String(list.length);
    els.sessionsTbody.replaceChildren();

    if (list.length === 0) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 6;
      td.className = 'empty-cell muted';
      td.textContent = state.topLevelSessions.length === 0
        ? (state.hasFullHistory
          ? 'No conversations indexed yet.'
          : 'No recent conversations indexed. Click "Load All Data" to load full history.')
        : (state.hasFullHistory
          ? 'No conversations match your filter.'
          : 'No recent conversations match your filter. Click "Load All Data" to search older history.');
      tr.appendChild(td);
      els.sessionsTbody.appendChild(tr);
      syncSelectAllCheckbox();
      return;
    }

    for (const s of visible) {
      const tr = document.createElement('tr');
      const isFocused = s.conversationId === focusedConversationId;
      tr.classList.toggle('focused-row', isFocused);
      tr.dataset.cid = s.conversationId;

      const tdCheck = document.createElement('td');
      tdCheck.className = 'col-check';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = selectedConversationIds.has(s.conversationId);
      cb.setAttribute('aria-label', `Select ${s.title || s.conversationId}`);
      cb.addEventListener('change', () => {
        if (cb.checked) {
          selectedConversationIds.add(s.conversationId);
        } else {
          selectedConversationIds.delete(s.conversationId);
        }
        syncSelectionUI();
      });
      tdCheck.appendChild(cb);

      const tdTitle = document.createElement('td');
      const titleDiv = document.createElement('div');
      titleDiv.className = 'conv-title';
      titleDiv.textContent = s.title || s.conversationId;
      titleDiv.title = s.title ? `${s.title} (${s.conversationId})` : s.conversationId;
      const subDiv = document.createElement('div');
      subDiv.className = 'conv-sub';
      const parts = [];
      if (s.workspace) parts.push(s.workspace);
      if (s.subagentCount > 0) parts.push(`${s.subagentCount} subagent${s.subagentCount === 1 ? '' : 's'}`);
      subDiv.textContent = parts.join(' · ') || s.conversationId.slice(0, 12);
      tdTitle.append(titleDiv, subDiv);

      const tdSource = document.createElement('td');
      const srcPill = document.createElement('span');
      srcPill.className = `src-pill ${s.source === 'cli' ? 'cli' : 'ide'}`;
      srcPill.textContent = s.source || 'ide';
      tdSource.appendChild(srcPill);

      const tdModel = document.createElement('td');
      tdModel.className = 'muted';
      tdModel.textContent = s.modelName || 'unknown';

      const tdTime = document.createElement('td');
      tdTime.className = 'muted';
      tdTime.textContent = formatRelativeTime(s.lastModifiedUtc);
      tdTime.title = s.lastModifiedUtc || '';

      const tdAction = document.createElement('td');
      const focusBtn = document.createElement('button');
      focusBtn.type = 'button';
      focusBtn.className = `btn btn-secondary btn-sm focus-btn${isFocused ? ' active' : ''}`;
      focusBtn.textContent = isFocused ? 'Focused' : 'Focus';
      focusBtn.title = 'Inspect this conversation in the Price Estimate panel below';
      focusBtn.addEventListener('click', () => {
        focusedConversationId = s.conversationId;
        renderSessionsTable();
        renderConversationCost(true);
      });
      tdAction.appendChild(focusBtn);

      tr.append(tdCheck, tdTitle, tdSource, tdModel, tdTime, tdAction);
      els.sessionsTbody.appendChild(tr);
    }
    syncSelectionUI();
  }

  function formatCurrency(amount, currency) {
    const val = Number(amount);
    if (!Number.isFinite(val)) return '--';
    const symbols = { EUR: '€', USD: '$', GBP: '£' };
    const prefix = symbols[currency] || `${currency || ''} `;
    const decimals = val > 0 && val < 1 ? 4 : 2;
    return `${prefix}${val.toFixed(decimals)}`;
  }

  function resolveModelPrice(modelName) {
    if (!modelName) return null;
    const key = String(modelName).trim().toLowerCase();
    if (!key || key === 'unknown') return null;

    const models = (state.pricingConfig && state.pricingConfig.models) || {};
    if (Object.prototype.hasOwnProperty.call(models, key)) {
      return models[key];
    }

    const suffixRe = /-(?:tiered-high|low|medium|high|n|default|preview|trial)$/;
    let stripped = key.replace(suffixRe, '');
    stripped = stripped.replace(suffixRe, '');
    if (stripped !== key && Object.prototype.hasOwnProperty.call(models, stripped)) {
      return models[stripped];
    }

    return null;
  }

  function renderPricingSourceStatus(customPrefix) {
    const cfg = state.pricingConfig || {};
    els.pricingStatusText.replaceChildren();
    if (cfg.sourceUrl) {
      const count = Object.values(cfg.models || {}).filter(Boolean).length;
      const converted = cfg.sourceCurrency && cfg.sourceCurrency !== cfg.currency;
      const currencyLabel = converted
        ? `${cfg.sourceCurrency}, converted to ${cfg.currency} with the loaded FX rate`
        : (cfg.currency || 'USD');
      const prefix = customPrefix || `Loaded ${count} model prices (${currencyLabel}) from ${cfg.sourceName || 'remote'}: `;
      els.pricingStatusText.appendChild(document.createTextNode(prefix));
      const link = document.createElement('a');
      link.className = 'source-link';
      link.href = cfg.sourceUrl;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = cfg.sourceUrl;
      els.pricingStatusText.appendChild(link);
    } else {
      els.pricingStatusText.textContent = customPrefix || 'Defaults from export-example · edit any price above';
    }
  }

  function renderFxStatus(customText) {
    const fx = state.pricingConfig && state.pricingConfig.fxRates;
    els.fxStatusText.replaceChildren();
    if (customText) {
      els.fxStatusText.textContent = customText;
      els.fxStatusText.classList.remove('hidden');
      return;
    }
    if (!fx || !fx.rates) {
      els.fxStatusText.classList.add('hidden');
      return;
    }
    const eur = Number(fx.rates.EUR);
    const gbp = Number(fx.rates.GBP);
    const datePart = fx.date ? `, ${fx.date}` : '';
    const text = `FX (${fx.sourceName || 'ECB'}${datePart}): 1 USD = ${eur.toFixed(4)} EUR · ${gbp.toFixed(4)} GBP `;
    els.fxStatusText.appendChild(document.createTextNode(text));
    if (fx.sourceUrl) {
      const link = document.createElement('a');
      link.className = 'source-link';
      link.href = fx.sourceUrl;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = fx.sourceUrl;
      els.fxStatusText.appendChild(link);
    }
    els.fxStatusText.classList.remove('hidden');
  }

  function convertPricesForCurrencyChange(prevCurrency, nextCurrency) {
    if (!prevCurrency || !nextCurrency || prevCurrency === nextCurrency) return false;
    const fx = state.pricingConfig && state.pricingConfig.fxRates;
    const rates = fx && fx.rates;
    if (!rates || !rates[prevCurrency] || !rates[nextCurrency]) return false;

    const factor = Number(rates[nextCurrency]) / Number(rates[prevCurrency]);
    if (!Number.isFinite(factor) || factor <= 0) return false;

    const models = (state.pricingConfig && state.pricingConfig.models) || {};
    for (const [k, entry] of Object.entries(models)) {
      if (!entry || typeof entry !== 'object') continue;
      models[k] = {
        input: Number(((Number(entry.input) || 0) * factor).toFixed(6)),
        cached: Number(((Number(entry.cached) || 0) * factor).toFixed(6)),
        output: Number(((Number(entry.output) || 0) * factor).toFixed(6))
      };
    }
    return true;
  }

  function cancelPendingPricingSave() {
    if (savePricingTimer) {
      clearTimeout(savePricingTimer);
      savePricingTimer = null;
    }
  }

  function scheduleSavePricing() {
    cancelPendingPricingSave();
    savePricingTimer = setTimeout(() => {
      savePricingTimer = null;
      vscode.postMessage({
        command: 'savePricingConfig',
        pricingConfig: state.pricingConfig
      });
    }, 200);
  }

  function formatPriceInputValue(val) {
    if (val === null || val === undefined || val === '') return '';
    const num = Number(val);
    return Number.isFinite(num) ? String(num) : '';
  }

  function formatTokenCount(count) {
    const n = Number(count) || 0;
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
    if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
    return String(Math.round(n));
  }

  const USAGE_FIELD_MAP = {
    input: 'nonCachedInput',
    cached: 'cachedInput',
    output: 'outputTokens'
  };

  function updateCostSummaryOnly() {
    const usages = getFocusedUsages();
    const currency = (state.pricingConfig && state.pricingConfig.currency) || 'EUR';

    let totalCost = 0;
    let hasAnyPriced = false;
    let isComplete = usages.length > 0;

    const rows = els.convModelsTbody.querySelectorAll('tr[data-model]');
    rows.forEach((tr) => {
      const modelName = tr.dataset.model;
      const usage = usages.find((u) => u.modelName === modelName);
      const price = resolveModelPrice(modelName);
      const costCell = tr.querySelector('.cost-model-price');
      const costValEl = tr.querySelector('.cost-total-val') || costCell;
      const totalTokEl = tr.querySelector('.cost-total-tokens');

      for (const [priceField, usageField] of Object.entries(USAGE_FIELD_MAP)) {
        const subEl = tr.querySelector(`.cost-submeta[data-field="${priceField}"]`);
        if (!subEl) continue;
        const tokCount = usage ? (Number(usage[usageField]) || 0) : 0;
        subEl.title = `${tokCount.toLocaleString()} tokens`;
        if (usage && price) {
          const catCost = (tokCount / 1_000_000) * (Number(price[priceField]) || 0);
          subEl.textContent = `${formatTokenCount(tokCount)} · ${formatCurrency(catCost, currency)}`;
        } else {
          subEl.textContent = `${formatTokenCount(tokCount)} tok`;
        }
      }

      if (totalTokEl) {
        const modelTokens = usage
          ? (Number(usage.nonCachedInput) || 0) + (Number(usage.cachedInput) || 0) + (Number(usage.outputTokens) || 0)
          : 0;
        totalTokEl.textContent = `${formatTokenCount(modelTokens)} tok`;
        totalTokEl.title = `${modelTokens.toLocaleString()} total tokens`;
      }

      if (!usage || !price) {
        isComplete = false;
        if (costCell) {
          if (costValEl) costValEl.textContent = 'Set prices';
          costCell.classList.add('unmatched');
        }
        return;
      }

      hasAnyPriced = true;
      const modelCost =
        (usage.nonCachedInput / 1_000_000) * (Number(price.input) || 0) +
        (usage.cachedInput / 1_000_000) * (Number(price.cached) || 0) +
        (usage.outputTokens / 1_000_000) * (Number(price.output) || 0);
      totalCost += modelCost;

      if (costCell) {
        if (costValEl) costValEl.textContent = formatCurrency(modelCost, currency);
        costCell.classList.remove('unmatched');
      }
    });

    els.convTotalCost.classList.remove('partial', 'unpriced');
    if (usages.length === 0) {
      els.convTotalCost.textContent = 'No model usage';
      els.convTotalCost.classList.add('unpriced');
    } else if (!hasAnyPriced) {
      els.convTotalCost.textContent = 'Set prices';
      els.convTotalCost.classList.add('unpriced');
    } else if (!isComplete) {
      els.convTotalCost.textContent = `${formatCurrency(totalCost, currency)} (partial)`;
      els.convTotalCost.classList.add('partial');
    } else {
      els.convTotalCost.textContent = formatCurrency(totalCost, currency);
    }

    renderFocusedInsights();
  }

  function renderFocusedInsights() {
    const insight = focusedConversationId && state.conversationInsights
      ? state.conversationInsights[focusedConversationId]
      : null;

    if (!focusedConversationId || !insight) {
      els.insightsBox.classList.add('hidden');
      els.insightsSubtitle.textContent = focusedConversationId
        ? 'No turn telemetry recorded for this conversation yet'
        : 'Click "Focus" on a conversation above to view live prompt & cache insights';
      return;
    }

    const focusedSession = state.topLevelSessions.find((s) => s.conversationId === focusedConversationId);
    const title = (focusedSession && focusedSession.title) || focusedConversationId;
    els.insightsSubtitle.textContent = `Focused: ${title}`;
    els.insightsBox.classList.remove('hidden');

    const lp = insight.lastPrompt;
    const sess = insight.session;
    const currency = (state.pricingConfig && state.pricingConfig.currency) || 'EUR';

    els.insightCallsLabel.textContent = lp.isTurnFallback ? 'Latest Turn API Call' : 'Last Prompt API Calls';
    els.insightPromptCalls.textContent = `${lp.calls} call${lp.calls === 1 ? '' : 's'}`;
    els.insightPromptTokens.textContent = `${formatTokenCount(lp.nonCachedInput)} in · ${formatTokenCount(lp.cachedInput)} cached · ${formatTokenCount(lp.outputTokens)} out`;

    els.insightPromptCache.classList.remove('cache-hit', 'cache-miss');
    if (lp.firstCacheRate === null) {
      els.insightPromptCache.textContent = 'No input';
      els.insightPromptCacheSub.textContent = '0 input tokens on first call';
    } else if (lp.firstCached === 0 && lp.firstNonCached > 0) {
      els.insightPromptCache.textContent = 'Cold Miss (0%)';
      els.insightPromptCache.classList.add('cache-miss');
      els.insightPromptCacheSub.textContent = `${formatTokenCount(lp.firstNonCached)} uncached on 1st call`;
    } else {
      els.insightPromptCache.textContent = `Hit (${lp.firstCacheRate}%)`;
      els.insightPromptCache.classList.add('cache-hit');
      els.insightPromptCacheSub.textContent = `${formatTokenCount(lp.firstCached)} cached · ${formatTokenCount(lp.firstNonCached)} new`;
    }

    els.insightPromptModel.textContent = lp.models.length > 0 ? lp.models.join(' → ') : 'unknown';
    els.insightPromptThinking.textContent = lp.thinkingLevels.length > 0
      ? `Thinking: ${lp.thinkingLevels.join(' → ')} (${formatTokenCount(lp.thinkingTokens)} tok)`
      : `Thinking tokens: ${formatTokenCount(lp.thinkingTokens)}`;

    let promptCost = 0;
    let allPriced = lp.perModelUsage.length > 0;
    let anyPriced = false;
    for (const mu of lp.perModelUsage) {
      const price = resolveModelPrice(mu.modelName);
      if (!price) {
        allPriced = false;
        continue;
      }
      anyPriced = true;
      promptCost +=
        (mu.nonCachedInput / 1_000_000) * (Number(price.input) || 0) +
        (mu.cachedInput / 1_000_000) * (Number(price.cached) || 0) +
        (mu.outputTokens / 1_000_000) * (Number(price.output) || 0);
    }
    if (!anyPriced) {
      els.insightPromptCost.textContent = 'Set prices';
      els.insightPromptCostSub.textContent = 'Configure rates in Panel 4';
    } else if (!allPriced) {
      els.insightPromptCost.textContent = `${formatCurrency(promptCost, currency)} (partial)`;
      els.insightPromptCostSub.textContent = 'Some models unpriced';
    } else {
      els.insightPromptCost.textContent = formatCurrency(promptCost, currency);
      els.insightPromptCostSub.textContent = `${lp.calls} call${lp.calls === 1 ? '' : 's'} total`;
    }

    const avgCalls = sess.userPrompts > 0 ? (sess.calls / sess.userPrompts).toFixed(1) : sess.calls;
    els.insightSessionPrompts.textContent = `${sess.userPrompts} prompts · ${sess.calls} calls (${avgCalls}/prompt)`;

    const ctxPct = sess.contextCeiling > 0 ? Math.round((sess.peakContext / sess.contextCeiling) * 100) : null;
    els.insightSessionContext.textContent = sess.contextCeiling > 0
      ? `${formatTokenCount(sess.peakContext)} / ${formatTokenCount(sess.contextCeiling)} (${ctxPct}%)`
      : formatTokenCount(sess.peakContext);

    els.insightSessionCache.textContent = sess.coldMisses > 0
      ? `${sess.cacheVolumeRate}% hit (${sess.coldMisses} cold reset${sess.coldMisses === 1 ? '' : 's'})`
      : `${sess.cacheVolumeRate}% hit (0 cold resets)`;
  }

  function renderConversationCost(forceRebuild = true) {
    if (!focusedConversationId) {
      els.conversationCostBox.classList.add('hidden');
      els.focusedCostControls.classList.add('hidden');
      els.focusedConvLabel.textContent = 'Click "Focus" on a conversation above to inspect token usage & cost';
      return;
    }

    const focusedSession = state.topLevelSessions.find((s) => s.conversationId === focusedConversationId);
    const labelTitle = (focusedSession && focusedSession.title) || focusedConversationId;
    els.focusedConvLabel.textContent = `Focused: ${labelTitle} (includes subagents & model switches)`;
    els.focusedCostControls.classList.remove('hidden');
    els.conversationCostBox.classList.remove('hidden');
    const currency = (state.pricingConfig && state.pricingConfig.currency) || 'EUR';
    if (els.currencySelect.value !== currency) {
      els.currencySelect.value = currency;
    }

    const usages = getFocusedUsages();
    if (!forceRebuild && els.convModelsTbody.contains(document.activeElement)) {
      const existingModels = Array.from(els.convModelsTbody.querySelectorAll('tr[data-model]')).map((tr) => tr.dataset.model);
      const nextModels = usages.map((u) => u.modelName);
      const sameModels =
        existingModels.length === nextModels.length &&
        existingModels.every((m, idx) => m === nextModels[idx]);
      if (sameModels) {
        updateCostSummaryOnly();
        return;
      }
    }

    els.convModelsTbody.replaceChildren();

    if (usages.length === 0) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 5;
      td.className = 'empty-cell muted';
      td.textContent = 'No model usage recorded for this conversation.';
      tr.appendChild(td);
      els.convModelsTbody.appendChild(tr);
      updateCostSummaryOnly();
      return;
    }

    for (const u of usages) {
      const tr = document.createElement('tr');
      tr.dataset.model = u.modelName;

      const tdModel = document.createElement('td');
      tdModel.className = 'cost-model-name';
      tdModel.textContent = u.modelName;
      tr.appendChild(tdModel);

      const currentPrice = resolveModelPrice(u.modelName);
      const fields = ['input', 'cached', 'output'];
      const rowInputs = {};

      for (const field of fields) {
        const td = document.createElement('td');
        td.className = 'num';
        const input = document.createElement('input');
        input.type = 'number';
        input.min = '0';
        input.step = 'any';
        input.placeholder = '0.00';
        input.className = 'price-input';
        input.value = currentPrice ? formatPriceInputValue(currentPrice[field]) : '';
        input.setAttribute('aria-label', `${u.modelName} ${field} price per 1M tokens`);
        rowInputs[field] = input;

        input.addEventListener('input', () => {
          const key = String(u.modelName).trim().toLowerCase();
          if (!state.pricingConfig.models) state.pricingConfig.models = {};

          const rawIn = rowInputs.input.value.trim();
          const rawCa = rowInputs.cached.value.trim();
          const rawOut = rowInputs.output.value.trim();

          if (rawIn === '' && rawCa === '' && rawOut === '') {
            state.pricingConfig.models[key] = null;
          } else {
            const parsedIn = rawIn === '' ? 0 : Math.max(0, Number(rawIn) || 0);
            const parsedCa = rawCa === '' ? 0 : Math.max(0, Number(rawCa) || 0);
            const parsedOut = rawOut === '' ? 0 : Math.max(0, Number(rawOut) || 0);
            state.pricingConfig.models[key] = {
              input: parsedIn,
              cached: parsedCa,
              output: parsedOut
            };
          }

          updateCostSummaryOnly();
          scheduleSavePricing();
        });

        td.appendChild(input);
        const subMeta = document.createElement('div');
        subMeta.className = 'cost-submeta';
        subMeta.dataset.field = field;
        td.appendChild(subMeta);
        tr.appendChild(td);
      }

      const tdCost = document.createElement('td');
      tdCost.className = 'num cost-model-price';
      const costVal = document.createElement('div');
      costVal.className = 'cost-total-val';
      const totalTok = document.createElement('div');
      totalTok.className = 'cost-submeta cost-total-tokens';
      tdCost.appendChild(costVal);
      tdCost.appendChild(totalTok);
      tr.appendChild(tdCost);

      els.convModelsTbody.appendChild(tr);
    }

    updateCostSummaryOnly();
  }

  function getTodayDateValue() {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function syncDateMax() {
    const today = getTodayDateValue();
    els.exportDate.max = today;
    if (els.exportDate.value && els.exportDate.value > today) {
      els.exportDate.value = today;
    }
  }

  function getLocalDayBoundsUtc(dateValue) {
    if (!dateValue) return null;
    const parts = dateValue.split('-').map(Number);
    if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return null;
    const [year, month, day] = parts;
    const start = new Date(year, month - 1, day, 0, 0, 0, 0);
    const end = new Date(year, month - 1, day, 23, 59, 59, 999);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return null;
    return { sinceUtc: start.toISOString(), untilUtc: end.toISOString() };
  }

  function showFeedback(text, isError) {
    els.exportFeedback.textContent = text;
    els.exportFeedback.classList.toggle('error', Boolean(isError));
    els.exportFeedback.classList.remove('hidden');
  }

  function renderAll() {
    syncDateMax();
    renderHeader();
    renderExportControls();
    renderConversationCost(false);
    renderPricingSourceStatus();
    renderFxStatus();
    renderSessionsTable();
  }

  function bindEvents() {
    els.loadAllBtn.addEventListener('click', () => {
      els.loadAllBtn.disabled = true;
      els.loadAllBtnText.textContent = 'Loading...';
      vscode.postMessage({ command: 'loadAllData' });
    });

    els.refreshBtn.addEventListener('click', () => {
      els.refreshBtn.disabled = true;
      els.refreshBtnText.textContent = 'Refreshing...';
      vscode.postMessage({ command: 'refresh' });
    });

    els.sourceSelect.addEventListener('change', () => {
      vscode.postMessage({
        command: 'setDataSource',
        dataSource: els.sourceSelect.value
      });
    });

    els.currencySelect.addEventListener('change', () => {
      const prevCurrency = (state.pricingConfig && state.pricingConfig.currency) || 'EUR';
      const nextCurrency = els.currencySelect.value;
      if (nextCurrency === prevCurrency) return;

      // Never relabel prices as a different currency without actually converting them.
      const converted = convertPricesForCurrencyChange(prevCurrency, nextCurrency);
      if (!converted) {
        els.currencySelect.value = prevCurrency;
        renderFxStatus('Click "Fetch FX Rate" first to convert prices to another currency (or edit the prices manually).');
        return;
      }

      state.pricingConfig.currency = nextCurrency;
      renderConversationCost(true);
      renderPricingSourceStatus();
      renderFxStatus();
      scheduleSavePricing();
    });

    els.fetchRemotePricesBtn.addEventListener('click', () => {
      cancelPendingPricingSave();
      els.fetchRemotePricesBtn.disabled = true;
      els.fetchRemotePricesBtn.textContent = 'Fetching...';
      els.pricingStatusText.textContent = 'Fetching free prices from LiteLLM / OpenRouter...';
      vscode.postMessage({ command: 'fetchRemotePrices' });
    });

    els.fetchFxBtn.addEventListener('click', () => {
      cancelPendingPricingSave();
      els.fetchFxBtn.disabled = true;
      els.fetchFxBtn.textContent = 'Fetching...';
      renderFxStatus('Fetching ECB reference FX rates...');
      vscode.postMessage({ command: 'fetchFxRates' });
    });

    els.resetPricingBtn.addEventListener('click', () => {
      cancelPendingPricingSave();
      if (state.pricingConfig) {
        delete state.pricingConfig.fxRates;
        delete state.pricingConfig.sourceUrl;
        delete state.pricingConfig.sourceName;
        delete state.pricingConfig.sourceCurrency;
      }
      els.pricingStatusText.textContent = 'Defaults from export-example · edit any price above';
      renderFxStatus();
      vscode.postMessage({ command: 'resetPricingConfig' });
    });

    function handleDateChange() {
      syncDateMax();
      renderSessionsTable();
    }

    els.exportDate.addEventListener('input', handleDateChange);
    els.exportDate.addEventListener('change', handleDateChange);

    els.todayDateBtn.addEventListener('click', () => {
      els.exportDate.value = getTodayDateValue();
      handleDateChange();
    });

    els.clearDateBtn.addEventListener('click', () => {
      els.exportDate.value = '';
      handleDateChange();
    });

    els.clearSelectedBtn.addEventListener('click', () => {
      selectedConversationIds.clear();
      syncSelectionUI();
      renderSessionsTable();
    });

    els.selectAllSessions.addEventListener('change', () => {
      for (const id of visibleSessionIds) {
        if (els.selectAllSessions.checked) {
          selectedConversationIds.add(id);
        } else {
          selectedConversationIds.delete(id);
        }
      }
      syncSelectionUI();
      renderSessionsTable();
    });

    els.browseDirBtn.addEventListener('click', () => {
      vscode.postMessage({ command: 'browseFolder' });
    });

    els.exportBtn.addEventListener('click', () => {
      const conversationIds = Array.from(selectedConversationIds);
      if (conversationIds.length === 0) {
        showFeedback('Check at least one conversation in the table above to export.', true);
        return;
      }
      els.exportBtn.disabled = true;
      els.exportBtn.textContent = 'Exporting...';
      vscode.postMessage({
        command: 'export',
        options: {
          scope: conversationIds.length === 1 ? 'conversation' : 'all',
          conversationId: conversationIds.length === 1 ? conversationIds[0] : undefined,
          conversationIds,
          format: els.exportFormat.value,
          targetDir: state.selectedExportDir || state.settings.exportDirectory || ''
        }
      });
    });

    els.sessionFilterInput.addEventListener('input', renderSessionsTable);
  }

  window.addEventListener('message', (event) => {
    const msg = event.data;
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'telemetryUpdate') {
      const prevFormat = state.settings.exportFormat;
      const keepLocalPricing = Boolean(savePricingTimer);
      const localPricing = state.pricingConfig;
      state = {
        ...state,
        ...msg.data,
        pricingConfig: keepLocalPricing ? localPricing : (msg.data && msg.data.pricingConfig) || state.pricingConfig,
        selectedExportDir: state.selectedExportDir || (msg.data && msg.data.settings && msg.data.settings.exportDirectory) || ''
      };
      if (state.settings && state.settings.exportFormat && state.settings.exportFormat !== prevFormat) {
        els.exportFormat.value = state.settings.exportFormat;
      }
      els.refreshBtn.disabled = false;
      els.refreshBtnText.textContent = 'Refresh';
      renderAll();
    } else if (msg.type === 'remotePricingResult') {
      els.fetchRemotePricesBtn.disabled = false;
      els.fetchRemotePricesBtn.textContent = 'Fetch Free Prices';
      if (msg.error) {
        els.pricingStatusText.textContent = `Fetch failed: ${msg.error}`;
      } else {
        const prefix = `Loaded ${msg.count || 0} model prices (${msg.currency || 'USD'}) from ${msg.sourceName || 'remote'}: `;
        if (msg.sourceUrl && state.pricingConfig) {
          state.pricingConfig.sourceName = msg.sourceName;
          state.pricingConfig.sourceUrl = msg.sourceUrl;
        }
        renderPricingSourceStatus(prefix);
      }
    } else if (msg.type === 'fxRatesResult') {
      els.fetchFxBtn.disabled = false;
      els.fetchFxBtn.textContent = 'Fetch FX Rate';
      if (msg.error) {
        renderFxStatus(`FX fetch failed: ${msg.error}`);
      } else if (msg.fxRates) {
        if (state.pricingConfig) state.pricingConfig.fxRates = msg.fxRates;
        renderFxStatus();
      }
    } else if (msg.type === 'folderSelected') {
      if (msg.targetDir) {
        state.selectedExportDir = msg.targetDir;
        renderExportControls();
      }
    } else if (msg.type === 'exportResult') {
      els.exportBtn.disabled = false;
      syncSelectionUI();
      if (msg.cancelled) return;
      if (msg.error) {
        showFeedback(`Export failed: ${msg.error}`, true);
      } else if (msg.result) {
        if (msg.result.targetDir && !state.selectedExportDir) {
          state.selectedExportDir = msg.result.targetDir;
          renderExportControls();
        }
        const summary = (msg.result.written || [])
          .map((w) => `${w.filename} (${w.rowCount})`)
          .join(', ');
        showFeedback(`Exported ${String(msg.result.format || '').toUpperCase()} to ${msg.result.targetDir}: ${summary}`, false);
      }
    }
  });

  if (els.exportDate && document.documentElement.lang) {
    els.exportDate.lang = document.documentElement.lang;
  }
  syncDateMax();
  bindEvents();
  syncSelectionUI();
  vscode.postMessage({ command: 'ready' });
})();
