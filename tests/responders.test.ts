import { describe, expect, it } from 'vitest';
import { extractMentions, mentionedParticipantIds } from '../supabase/functions/group-chat/lib/mentions.ts';
import { chainHasRoom, planResponders } from '../supabase/functions/group-chat/lib/responders.ts';
import { ai } from './fixtures';

const claude = ai('claude', 'Claude', { sort: 1 });
const gpt = ai('chatgpt', 'ChatGPT', { sort: 2 });
const muse = ai('muse', 'Muse', { sort: 3 });
const all = [claude, gpt, muse];
const connected = () => true;

describe('mentions', () => {
  it('finds @handles case-insensitively and ignores emails', () => {
    expect(extractMentions('hey @Claude and @chatgpt, mail me at a@b.com')).toEqual(['claude', 'chatgpt']);
  });
  it('strips trailing punctuation', () => {
    expect(extractMentions('thoughts @Muse.')).toEqual(['muse']);
  });
  it('@all mentions every enabled AI', () => {
    expect(mentionedParticipantIds('@all go', [...all, ai('x', 'Off', { enabled: false })])).toEqual(['claude', 'chatgpt', 'muse']);
  });
  it('matches multi-word names without spaces', () => {
    expect(mentionedParticipantIds('@MuseSpark hi', [ai('ms', 'Muse Spark')])).toEqual(['ms']);
  });
});

describe('planResponders', () => {
  it('human message: mentioned AIs answer', () => {
    expect(planResponders({ sender_kind: 'human', sender_id: null, text: '@Claude hi' }, all, { ai_banter: false }, connected).ids).toEqual(['claude']);
  });
  it('human message: auto-reply AIs answer without a mention, in sort order', () => {
    const ps = [ai('b', 'B', { auto_reply: true, sort: 2 }), ai('a', 'A', { auto_reply: true, sort: 1 })];
    expect(planResponders({ sender_kind: 'human', sender_id: null, text: 'hello' }, ps, { ai_banter: false }, connected).ids).toEqual(['a', 'b']);
  });
  it('bot (Grok Bot) messages behave like human messages', () => {
    const ps = [ai('a', 'A', { auto_reply: true })];
    expect(planResponders({ sender_kind: 'bot', sender_id: null, text: 'yo' }, ps, { ai_banter: false }, connected).ids).toEqual(['a']);
  });
  it('AI message: auto-reply AIs stay quiet unless banter is on', () => {
    const ps = [ai('a', 'A', { auto_reply: true }), ai('b', 'B', { auto_reply: true })];
    const m = { sender_kind: 'ai' as const, sender_id: 'a', text: 'I think so' };
    expect(planResponders(m, ps, { ai_banter: false }, connected).ids).toEqual([]);
    expect(planResponders(m, ps, { ai_banter: true }, connected).ids).toEqual(['b']);
  });
  it('AI message: a mentioned AI answers, but never the author itself', () => {
    const m = { sender_kind: 'ai' as const, sender_id: 'claude', text: '@ChatGPT what do you think? @Claude' };
    expect(planResponders(m, all, { ai_banter: false }, connected).ids).toEqual(['chatgpt']);
  });
  it('system notes never trigger anyone', () => {
    expect(planResponders({ sender_kind: 'system', sender_id: null, text: '@all' }, all, { ai_banter: true }, connected).ids).toEqual([]);
  });
  it('mentioned but not connected AIs are reported, auto ones skipped silently', () => {
    const ps = [ai('a', 'A'), ai('b', 'B', { auto_reply: true })];
    const plan = planResponders({ sender_kind: 'human', sender_id: null, text: '@A hi' }, ps, { ai_banter: false }, () => false);
    expect(plan).toEqual({ ids: [], notConnected: ['a'] });
  });
  it('disabled AIs never answer', () => {
    const ps = [ai('a', 'A', { enabled: false, auto_reply: true })];
    expect(planResponders({ sender_kind: 'human', sender_id: null, text: '@A' }, ps, { ai_banter: false }, connected).ids).toEqual([]);
  });
});

describe('chainHasRoom (loop guard)', () => {
  it('allows replies until the cap, and never after Stop', () => {
    expect(chainHasRoom(0, 6, false)).toBe(true);
    expect(chainHasRoom(5, 6, false)).toBe(true);
    expect(chainHasRoom(6, 6, false)).toBe(false);
    expect(chainHasRoom(0, 6, true)).toBe(false);
  });
});
