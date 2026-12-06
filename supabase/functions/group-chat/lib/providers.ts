import type { Participant } from './types.ts';
import type { ChatTurn } from './history.ts';

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export class ProviderError extends Error {
  constructor(message: string, public status?: number) {
    super(message);
  }
}

const DEFAULT_BASE: Record<Participant['kind'], string> = {
  anthropic: 'https://api.anthropic.com/v1',
  openai: 'https://api.openai.com/v1',
  xai: 'https://api.x.ai/v1',
  openai_compatible: '',
};

export function baseUrlFor(p: Pick<Participant, 'kind' | 'base_url'>): string {
  const raw = (p.base_url || DEFAULT_BASE[p.kind] || '').trim().replace(/\/+$/, '');
  if (!/^https:\/\//i.test(raw)) throw new ProviderError('This AI needs an https:// base URL.');
  return raw;
}

/** Build the HTTP request for one AI reply. Exported for tests. */
export function buildRequest(
  p: Participant,
  apiKey: string,
  system: string,
  turns: ChatTurn[],
): { url: string; init: RequestInit } {
  const base = baseUrlFor(p);
  const format = p.kind === 'anthropic' ? 'messages' : p.api_format;
  if (format === 'messages') {
    return {
      url: `${base}/messages`,
      init: {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({ model: p.model, max_tokens: 1500, system, messages: turns }),
      },
    };
  }
  const headers = { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` };
  if (format === 'responses') {
    return {
      url: `${base}/responses`,
      init: {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: p.model,
          instructions: system,
          input: turns.map((t) => ({ role: t.role, content: t.content })),
          max_output_tokens: 1500,
          store: false,
        }),
      },
    };
  }
  return {
    url: `${base}/chat/completions`,
    init: {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: p.model,
        messages: [{ role: 'system', content: system }, ...turns],
        max_tokens: 1500,
      }),
    },
  };
}

/** Pull the reply text out of any of the three response shapes. Exported for tests. */
export function extractText(json: any): string {
  if (!json || typeof json !== 'object') return '';
  // Anthropic Messages
  if (Array.isArray(json.content)) {
    return json.content.filter((b: any) => b?.type === 'text').map((b: any) => b.text).join('\n').trim();
  }
  // OpenAI-style Responses
  if (typeof json.output_text === 'string' && json.output_text) return json.output_text.trim();
  if (Array.isArray(json.output)) {
    const parts: string[] = [];
    for (const item of json.output) {
      if (item?.type === 'message' && Array.isArray(item.content)) {
        for (const c of item.content) if (c?.type === 'output_text' && typeof c.text === 'string') parts.push(c.text);
      }
    }
    return parts.join('\n').trim();
  }
  // Chat Completions
  const msg = json.choices?.[0]?.message?.content;
  if (typeof msg === 'string') return msg.trim();
  if (Array.isArray(msg)) return msg.map((c: any) => c?.text ?? '').join('').trim();
  return '';
}

function friendlyError(status: number, body: string): string {
  if (status === 401 || status === 403) return 'the API key was rejected. Check that it was pasted correctly.';
  if (status === 402 || /credit|billing|quota|insufficient/i.test(body)) return 'the account looks out of credit. Add credit in its billing page.';
  if (status === 404 || /model/i.test(body) && status === 400) return 'the model name was not found. Check the model in Settings.';
  if (status === 429) return 'it is rate limited right now. Try again in a minute.';
  return `the service answered with an error (${status}).`;
}

export async function callModel(
  p: Participant,
  apiKey: string,
  system: string,
  turns: ChatTurn[],
  fetchImpl: FetchLike = fetch,
  timeoutMs = 90000,
): Promise<string> {
  const { url, init } = buildRequest(p, apiKey, system, turns);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res: Response;
  try {
    res = await fetchImpl(url, { ...init, signal: ctrl.signal });
  } catch (e) {
    throw new ProviderError(ctrl.signal.aborted ? 'it took too long to answer.' : 'could not reach the service.');
  } finally {
    clearTimeout(timer);
  }
  const body = await res.text();
  if (!res.ok) throw new ProviderError(friendlyError(res.status, body), res.status);
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    throw new ProviderError('the service sent back something unreadable.');
  }
  const text = extractText(json);
  if (!text) throw new ProviderError('it sent back an empty reply.');
  return text;
}
