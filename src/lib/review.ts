/**
 * Polite rating prompt: asks once after real use, never during the first day,
 * "Not now" waits two weeks, and "No thanks" or giving a rating stops it for good.
 */
export interface ReviewState {
  firstUse: number;
  messagesSent: number;
  snoozedUntil: number;
  done: boolean;
}

export const MIN_MESSAGES = 10;
export const MIN_AGE_MS = 24 * 60 * 60 * 1000;
export const SNOOZE_MS = 14 * 24 * 60 * 60 * 1000;

export function freshState(now: number): ReviewState {
  return { firstUse: now, messagesSent: 0, snoozedUntil: 0, done: false };
}

export function shouldAskForReview(s: ReviewState, now: number): boolean {
  return !s.done && s.messagesSent >= MIN_MESSAGES && now - s.firstUse >= MIN_AGE_MS && now >= s.snoozedUntil;
}

export function recordMessageSent(s: ReviewState): ReviewState {
  return { ...s, messagesSent: s.messagesSent + 1 };
}

export function snooze(s: ReviewState, now: number): ReviewState {
  return { ...s, snoozedUntil: now + SNOOZE_MS };
}

export function finish(s: ReviewState): ReviewState {
  return { ...s, done: true };
}

export function parseState(raw: string | null, now: number): ReviewState {
  if (!raw) return freshState(now);
  try {
    const v = JSON.parse(raw);
    if (typeof v.firstUse === 'number' && typeof v.messagesSent === 'number') {
      return { firstUse: v.firstUse, messagesSent: v.messagesSent, snoozedUntil: Number(v.snoozedUntil) || 0, done: !!v.done };
    }
  } catch {
    /* fall through */
  }
  return freshState(now);
}
