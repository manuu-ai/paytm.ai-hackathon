import { config } from '../config';

type Block = { type: 'text'; text: string } | { type: 'image'; source: { type: 'base64'; media_type: string; data: string } };

export const llmStats = {
  attempts: 0,
  successes: 0,
  fallbacks: 0,
  lastError: null as string | null,
};

/** Minimal Claude client with structured error tracking. Returns null on any failure so callers always have a deterministic fallback. */
export async function claudeJson<T = any>(system: string, content: Block[], maxTokens = 600): Promise<T | null> {
  if (!config.anthropicKey) return null;
  llmStats.attempts++;
  try {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': config.anthropicKey, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: config.model, max_tokens: maxTokens, system, messages: [{ role: 'user', content }] }),
      signal: AbortSignal.timeout(9000),
    });
    if (!res.ok) {
      llmStats.fallbacks++;
      llmStats.lastError = `http_${res.status}`;
      console.warn(JSON.stringify({ event: 'llm_http_error', status: res.status, model: config.model }));
      return null;
    }
    const data: any = await res.json();
    const text: string = (data.content ?? []).filter((b: any) => b.type === 'text').map((b: any) => b.text).join('');
    const s = text.indexOf('{'), e = text.lastIndexOf('}');
    if (s < 0 || e <= s) {
      llmStats.fallbacks++;
      llmStats.lastError = 'invalid_json_envelope';
      console.warn(JSON.stringify({ event: 'llm_parse_error', reason: 'no_json_object' }));
      return null;
    }
    const parsed = JSON.parse(text.slice(s, e + 1)) as T;
    llmStats.successes++;
    return parsed;
  } catch (err: any) {
    llmStats.fallbacks++;
    llmStats.lastError = err?.name === 'TimeoutError' ? 'timeout' : 'request_failed';
    console.warn(JSON.stringify({ event: 'llm_request_failed', error: llmStats.lastError, message: String(err?.message ?? err) }));
    return null;
  }
}
