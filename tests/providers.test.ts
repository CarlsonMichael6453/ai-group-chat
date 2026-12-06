import { describe, expect, it } from 'vitest';
import { buildRequest, callModel, extractText, ProviderError } from '../supabase/functions/group-chat/lib/providers.ts';
import { ai } from './fixtures';

const turns = [{ role: 'user' as const, content: 'Michael: hi' }];

describe('buildRequest', () => {
  it('Claude uses the Anthropic Messages API with x-api-key', () => {
    const r = buildRequest(ai('claude', 'Claude', { kind: 'anthropic', api_format: 'messages', base_url: 'https://api.anthropic.com/v1', model: 'claude-sonnet-5-5' }), 'k', 'sys', turns);
    expect(r.url).toBe('https://api.anthropic.com/v1/messages');
    const headers = r.init.headers as Record<string, string>;
    expect(headers['x-api-key']).toBe('k');
    expect(headers['anthropic-version']).toBe('2023-06-01');
    const body = JSON.parse(String(r.init.body));
    expect(body).toMatchObject({ model: 'claude-sonnet-5-5', system: 'sys', messages: turns });
  });
  it('ChatGPT uses the OpenAI Responses API with a bearer token', () => {
    const r = buildRequest(ai('chatgpt', 'ChatGPT', { kind: 'openai', api_format: 'responses', base_url: null }), 'k', 'sys', turns);
    expect(r.url).toBe('https://api.openai.com/v1/responses');
    expect((r.init.headers as Record<string, string>).authorization).toBe('Bearer k');
    expect(JSON.parse(String(r.init.body))).toMatchObject({ instructions: 'sys', input: turns, store: false });
  });
  it('Muse / any OpenAI-compatible API uses Chat Completions at its base URL', () => {
    const r = buildRequest(ai('muse', 'Muse', { base_url: 'https://api.meta.ai/v1/', model: 'muse-spark-1.3' }), 'k', 'sys', turns);
    expect(r.url).toBe('https://api.meta.ai/v1/chat/completions');
    expect(JSON.parse(String(r.init.body)).messages[0]).toEqual({ role: 'system', content: 'sys' });
  });
  it('refuses non-https base URLs', () => {
    expect(() => buildRequest(ai('x', 'X', { base_url: 'http://insecure.example.com' }), 'k', 's', turns)).toThrow(ProviderError);
  });
});

describe('extractText', () => {
  it('reads Anthropic, Responses and Chat Completions shapes', () => {
    expect(extractText({ content: [{ type: 'thinking', thinking: '...' }, { type: 'text', text: 'Hi' }] })).toBe('Hi');
    expect(extractText({ output: [{ type: 'reasoning' }, { type: 'message', content: [{ type: 'output_text', text: 'Yo' }] }] })).toBe('Yo');
    expect(extractText({ output_text: 'Direct' })).toBe('Direct');
    expect(extractText({ choices: [{ message: { content: 'Hey' } }] })).toBe('Hey');
    expect(extractText(null)).toBe('');
  });
});

describe('callModel', () => {
  const p = ai('muse', 'Muse');
  it('returns the reply text', async () => {
    const f = async () => new Response(JSON.stringify({ choices: [{ message: { content: ' Hello ' } }] }), { status: 200 });
    await expect(callModel(p, 'k', 's', turns, f)).resolves.toBe('Hello');
  });
  it('turns a 401 into a plain-language error', async () => {
    const f = async () => new Response('{"error":"bad key"}', { status: 401 });
    await expect(callModel(p, 'k', 's', turns, f)).rejects.toThrow(/key was rejected/);
  });
  it('explains missing credit', async () => {
    const f = async () => new Response('{"error":{"message":"insufficient credit balance"}}', { status: 400 });
    await expect(callModel(p, 'k', 's', turns, f)).rejects.toThrow(/out of credit/);
  });
  it('handles network failures', async () => {
    const f = async () => {
      throw new TypeError('fetch failed');
    };
    await expect(callModel(p, 'k', 's', turns, f)).rejects.toThrow(/could not reach/);
  });
  it('rejects empty replies', async () => {
    const f = async () => new Response('{"choices":[{"message":{"content":""}}]}', { status: 200 });
    await expect(callModel(p, 'k', 's', turns, f)).rejects.toThrow(/empty/);
  });
});
