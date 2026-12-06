'use strict';
/*
 * Next-line suggestions through the Claude API — plain Node, no Electron.
 * The caller supplies `fetch` and the API key, so this file can be tested offline.
 *
 * Request format follows https://platform.claude.com/docs/en/api/overview
 *  - no temperature/top_p/top_k (rejected from API version 2026-10-21)
 *  - no assistant prefill (rejected by current models)
 *  - thinking is on by default and counts toward max_tokens, so max_tokens leaves
 *    room for it and the reply is read by block type, not position
 */
const API_URL = 'https://api.anthropic.com/v1/messages';
const API_VERSION = '2026-10-21';
const MAX_BEFORE = 12000;   // characters of draft sent ahead of the insertion point (roughly 3,000 tokens)
const MAX_AFTER = 1500;

const SYSTEM = `You help a writer keep their momentum. You are shown their draft so far. Write the opening sentence of the paragraph that comes next.

- Write exactly one sentence in the writer's own voice: the same tense, point of view, register and spelling conventions as the draft.
- Move the piece forward. Do not summarise or repeat what is already on the page.
- Reply with the sentence alone: no quotation marks around it, no preamble, no explanation, no alternatives.`;

function clip(text, max, fromEnd) {
  text = String(text || '');
  if (text.length <= max) return text;
  if (fromEnd) {
    const cut = text.slice(-max);
    const para = cut.indexOf('\n\n');       // start on a paragraph boundary when one is near
    return para > -1 && para < max * 0.25 ? cut.slice(para + 2) : cut;
  }
  return text.slice(0, max);
}

function buildRequest({ model, title, before, after, avoid }) {
  const parts = [];
  if (title) parts.push(`<title>\n${String(title).slice(0, 300)}\n</title>`);
  parts.push(`<draft_so_far>\n${clip(before, MAX_BEFORE, true)}\n</draft_so_far>`);
  const next = clip(after, MAX_AFTER, false).trim();
  if (next) parts.push(`<text_that_follows>\n${next}\n</text_that_follows>`);
  const seen = (Array.isArray(avoid) ? avoid : []).filter(Boolean).slice(-4);
  if (seen.length) {
    parts.push(`<already_suggested>\n${seen.map(s => `- ${String(s).slice(0, 400)}`).join('\n')}\n</already_suggested>\nThe writer passed on those. Take the paragraph somewhere different.`);
  }
  parts.push(next
    ? 'Write the first sentence of the next paragraph, so that it leads naturally toward the text that follows.'
    : 'Write the first sentence of the next paragraph.');
  const body = {
    model,
    max_tokens: 2000,
    system: SYSTEM,
    messages: [{ role: 'user', content: parts.join('\n\n') }],
  };
  // Sonnet 5.5 defaults to high effort; one sentence doesn't need it, and medium answers sooner.
  if (model === 'claude-sonnet-5-5') body.output_config = { effort: 'medium' };
  return body;
}

/** One line, no wrapping quotes, sensible length. */
function cleanSuggestion(raw) {
  let text = String(raw || '').split(/\n+/).map(l => l.trim()).find(Boolean) || '';
  const pairs = [['"', '"'], ['“', '”'], ['‘', '’'], ["'", "'"]];
  for (const [open, close] of pairs) {
    if (text.length > 2 && text.startsWith(open) && text.endsWith(close)) {
      const inner = text.slice(1, -1);
      if (!inner.includes(open) && !inner.includes(close)) { text = inner.trim(); break; }
    }
  }
  return text.slice(0, 600);
}

function explain(status, data) {
  const detail = data && data.error && typeof data.error.message === 'string' ? data.error.message : '';
  if (status === 401) return { code: 'bad-key', message: 'Anthropic didn’t accept that API key. Check it under Aa.' };
  if (/credit/i.test(detail)) return { code: 'credits', message: 'The API account is out of credits. Add some in the Claude Console.' };
  if (/workspace/i.test(detail)) return { code: 'workspace', message: 'This API key isn’t tied to a workspace. Create one scoped to a workspace in the Claude Console.' };
  if (status === 403) return { code: 'forbidden', message: 'This API key isn’t allowed to use that model.' };
  if (status === 404) return { code: 'model', message: 'That model isn’t available to this API key. Pick the other one under Aa.' };
  if (status === 429) return { code: 'rate', message: 'Too many requests just now. Try again in a moment.' };
  if (status === 529 || status >= 500) return { code: 'busy', message: 'Anthropic’s servers are busy. Try again in a moment.' };
  return { code: 'error', message: detail ? `The request was turned down: ${detail.slice(0, 160)}` : 'The suggestion couldn’t be fetched.' };
}

/**
 * @param {object} input   { model, title, before, after, avoid }
 * @param {object} deps    { fetch, apiKey, url?, timeoutMs? }
 * @returns {Promise<{text: string} | {error: true, code: string, message: string}>}
 */
async function suggest(input, deps) {
  if (!deps.apiKey) return { error: true, code: 'no-key', message: 'Add an Anthropic API key to turn on suggestions.' };
  if (!String(input.before || '').trim() && !String(input.title || '').trim()) {
    return { error: true, code: 'empty', message: 'Write a few lines first. Suggestions follow from what’s on the page.' };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs || 30000);
  let res, data = null;
  try {
    res = await deps.fetch(deps.url || API_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': deps.apiKey,
        'anthropic-version': API_VERSION,
      },
      body: JSON.stringify(buildRequest(input)),
      signal: controller.signal,
    });
    try { data = await res.json(); } catch { data = null; }
  } catch (err) {
    const timedOut = err && err.name === 'AbortError';
    return { error: true, code: timedOut ? 'timeout' : 'offline', message: timedOut ? 'That took too long. Try again.' : 'Couldn’t reach Anthropic. Check the internet connection.' };
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) return { error: true, ...explain(res.status, data) };
  const blocks = data && Array.isArray(data.content) ? data.content : [];
  const text = cleanSuggestion(blocks.filter(b => b && b.type === 'text').map(b => b.text).join(''));
  if (!text) {
    return { error: true, code: data && data.stop_reason === 'refusal' ? 'refusal' : 'blank', message: 'No suggestion came back for this passage. Try again, or write on.' };
  }
  return { text };
}

module.exports = { suggest, buildRequest, cleanSuggestion, explain, API_URL, API_VERSION };
