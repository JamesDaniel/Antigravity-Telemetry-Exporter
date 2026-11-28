/**
 * RFC 4180 CSV serializer for the 3-file BigQuery / Gemini Web export bundle:
 * - turns.csv
 * - sessions.csv
 * - quota_snapshots.csv
 */

const TURN_COLUMNS = [
  'observed_at_utc',
  'timestamp_source',
  'conversation_id',
  'turn_idx',
  'model_name',
  'workspace',
  'source',
  'is_subagent',
  'non_cached_input',
  'cached_input',
  'output_tokens',
  'thinking_tokens',
  'response_tokens',
  'context_tokens',
  'context_ceiling',
  'is_compacted',
  'compacted_amount'
];

const SESSION_COLUMNS = [
  'conversation_id',
  'parent_conversation_id',
  'nesting_depth',
  'subagent_role',
  'workspace',
  'source',
  'title',
  'last_modified_utc',
  'calls',
  'model_name',
  'total_non_cached_input',
  'total_cached_input',
  'total_output',
  'total_thinking',
  'total_response',
  'peak_context',
  'compactions_count',
  'cache_volume_rate',
  'user_prompts',
  'assistant_responses',
  'total_tool_calls',
  'executed_commands',
  'subagents_invoked',
  'web_requests',
  'analyzed_images',
  'files_read_count',
  'files_modified_count'
];

const QUOTA_COLUMNS = [
  'captured_at_utc',
  'pool',
  'window',
  'remaining_pct',
  'reset_time_utc'
];

function escapeCsvCell(value) {
  if (value === null || value === undefined) return '';
  const str = String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function toCsv(headers, rows) {
  const lines = [headers.map(escapeCsvCell).join(',')];
  for (const row of rows) {
    lines.push(row.map(escapeCsvCell).join(','));
  }
  return `${lines.join('\n')}\n`;
}

/**
 * Formats a normalized telemetry snapshot into the 3-file CSV bundle.
 *
 * @param {{ turns?: any[], sessions?: any[], quotaSnapshots?: any[] }} snapshot
 * @param {{ includeTitles?: boolean }} [options]
 * @returns {Array<{ filename: string, content: string, rowCount: number }>}
 */
function formatCsvBundle(snapshot, options = {}) {
  const includeTitles = options.includeTitles !== false;
  const turns = snapshot.turns || [];
  const sessions = snapshot.sessions || [];
  const quotaSnapshots = snapshot.quotaSnapshots || [];

  const turnRows = turns.map((t) => [
    t.observedAtUtc,
    t.timestampSource,
    t.conversationId,
    t.turnIdx,
    t.modelName,
    t.workspace,
    t.source,
    t.isSubagent ? 'true' : 'false',
    t.nonCachedInput,
    t.cachedInput,
    t.outputTokens,
    t.thinkingTokens,
    t.responseTokens,
    t.contextTokens,
    t.contextCeiling,
    t.isCompacted ? 'true' : 'false',
    t.compactedAmount
  ]);

  const sessionRows = sessions.map((s) => [
    s.conversationId,
    s.parentConversationId,
    s.nestingDepth,
    s.subagentRole,
    s.workspace,
    s.source,
    includeTitles ? s.title : '',
    s.lastModifiedUtc,
    s.calls,
    s.modelName,
    s.totalNonCachedInput,
    s.totalCachedInput,
    s.totalOutput,
    s.totalThinking,
    s.totalResponse,
    s.peakContext,
    s.compactionsCount,
    s.cacheVolumeRate,
    s.userPrompts,
    s.assistantResponses,
    s.totalToolCalls,
    s.executedCommands,
    s.subagentsInvoked,
    s.webRequests,
    s.analyzedImages,
    s.filesReadCount,
    s.filesModifiedCount
  ]);

  const quotaRows = quotaSnapshots.map((q) => [
    q.capturedAtUtc,
    q.pool,
    q.window,
    q.remainingPct,
    q.resetTimeUtc
  ]);

  return [
    { filename: 'turns.csv', content: toCsv(TURN_COLUMNS, turnRows), rowCount: turnRows.length },
    { filename: 'sessions.csv', content: toCsv(SESSION_COLUMNS, sessionRows), rowCount: sessionRows.length },
    { filename: 'quota_snapshots.csv', content: toCsv(QUOTA_COLUMNS, quotaRows), rowCount: quotaRows.length }
  ];
}

module.exports = {
  TURN_COLUMNS,
  SESSION_COLUMNS,
  QUOTA_COLUMNS,
  escapeCsvCell,
  formatCsvBundle
};
