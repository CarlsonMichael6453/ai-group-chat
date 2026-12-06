import { describe, expect, it } from 'vitest';
import { colorFor, escapeHtml, initials, renderText } from '../src/lib/format';
import { buildFeedbackMailto, feedbackBody } from '../src/lib/feedback';
import { finish, freshState, MIN_AGE_MS, MIN_MESSAGES, parseState, recordMessageSent, shouldAskForReview, snooze, SNOOZE_MS } from '../src/lib/review';
import { FEEDBACK_EMAIL } from '../src/config';
import { hmacHex, isSafeHttpsUrl, safeEqual, sha256Hex, slugify } from '../supabase/functions/group-chat/lib/util.ts';

describe('format', () => {
  it('escapes HTML so messages cannot inject markup', () => {
    expect(renderText('<img src=x onerror=alert(1)>')).not.toContain('<img');
    expect(escapeHtml('"&\'')).toBe('&quot;&amp;&#39;');
  });
  it('links, bold, code and mentions', () => {
    const h = renderText('see https://example.com **now** `x` @Claude');
    expect(h).toContain('<a href="https://example.com"');
    expect(h).toContain('<strong>now</strong>');
    expect(h).toContain('<code>x</code>');
    expect(h).toContain('<span class="mention">@Claude</span>');
  });
  it('code blocks keep their content escaped', () => {
    expect(renderText('```js\n<b>\n```')).toBe('<pre><code>&lt;b&gt;\n</code></pre>');
  });
  it('initials and stable colors', () => {
    expect(initials('Michael Carlson')).toBe('MC');
    expect(initials('Mobile App Boss')).toBe('MB');
    expect(colorFor('Michael')).toBe(colorFor('michael'));
  });
});

describe('feedback', () => {
  it('sends to the standing feedback inbox', () => {
    expect(FEEDBACK_EMAIL).toBe('bykeh1sy@mail.grokbot.com');
    const link = buildFeedbackMailto(FEEDBACK_EMAIL, { rating: 4, message: 'Nice', name: 'Michael', appVersion: '1.0.0', userAgent: 'iPhone' })!;
    expect(link.startsWith('mailto:bykeh1sy@mail.grokbot.com?subject=')).toBe(true);
    expect(decodeURIComponent(link)).toContain('(4/5)');
  });
  it('refuses placeholder or invalid inboxes', () => {
    const f = { rating: null, message: 'x', name: '', appVersion: '1', userAgent: 'u' };
    expect(buildFeedbackMailto('feedback@example.com', f)).toBeNull();
    expect(buildFeedbackMailto('nope', f)).toBeNull();
  });
  it('body includes rating stars and device', () => {
    expect(feedbackBody({ rating: 2, message: '', name: 'M', appVersion: '1', userAgent: 'UA' })).toContain('★★☆☆☆');
  });
});

describe('review prompt', () => {
  const t0 = 1_000_000_000_000;
  it('waits for real use and at least a day', () => {
    let s = freshState(t0);
    for (let i = 0; i < MIN_MESSAGES; i++) s = recordMessageSent(s);
    expect(shouldAskForReview(s, t0 + 1000)).toBe(false);
    expect(shouldAskForReview(s, t0 + MIN_AGE_MS)).toBe(true);
  });
  it('Not now snoozes two weeks; No thanks stops for good', () => {
    let s = freshState(t0);
    for (let i = 0; i < MIN_MESSAGES; i++) s = recordMessageSent(s);
    const now = t0 + MIN_AGE_MS;
    const snoozed = snooze(s, now);
    expect(shouldAskForReview(snoozed, now + 1000)).toBe(false);
    expect(shouldAskForReview(snoozed, now + SNOOZE_MS)).toBe(true);
    expect(shouldAskForReview(finish(s), now + SNOOZE_MS * 10)).toBe(false);
  });
  it('parses saved state safely', () => {
    expect(parseState('garbage', t0)).toEqual(freshState(t0));
    expect(parseState(JSON.stringify({ firstUse: 5, messagesSent: 3, done: true }), t0)).toEqual({ firstUse: 5, messagesSent: 3, snoozedUntil: 0, done: true });
  });
});

describe('server utils', () => {
  it('hashes and compares', async () => {
    expect(await sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(safeEqual('a', 'a')).toBe(true);
    expect(safeEqual('a', 'b')).toBe(false);
    expect(safeEqual('a', 'ab')).toBe(false);
    expect((await hmacHex('k', 'body')).length).toBe(64);
  });
  it('only allows public https URLs', () => {
    expect(isSafeHttpsUrl('https://api.meta.ai/v1')).toBe(true);
    expect(isSafeHttpsUrl('http://api.meta.ai/v1')).toBe(false);
    expect(isSafeHttpsUrl('https://localhost/x')).toBe(false);
    expect(isSafeHttpsUrl('https://192.168.1.2/x')).toBe(false);
    expect(isSafeHttpsUrl('not a url')).toBe(false);
  });
  it('slugifies names', () => {
    expect(slugify('Muse Spark!')).toBe('muse-spark');
    expect(slugify('***')).toBe('ai');
  });
});
