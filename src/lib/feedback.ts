export interface FeedbackInput {
  rating: number | null;
  message: string;
  name: string;
  appVersion: string;
  userAgent: string;
}

export function feedbackSubject(rating: number | null): string {
  return `AI Group Chat feedback${rating ? ` (${rating}/5)` : ''}`;
}

export function feedbackBody(f: FeedbackInput): string {
  return [
    f.message.trim() || '(no message)',
    '',
    '---',
    `Rating: ${f.rating ? '★'.repeat(f.rating) + '☆'.repeat(5 - f.rating) : 'not given'}`,
    `From: ${f.name || 'unknown'}`,
    `App: AI Group Chat ${f.appVersion}`,
    `Device: ${f.userAgent}`,
  ].join('\n');
}

export function buildFeedbackMailto(email: string, f: FeedbackInput): string | null {
  const to = email.trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to) || to === 'feedback@example.com') return null;
  return `mailto:${to}?subject=${encodeURIComponent(feedbackSubject(f.rating))}&body=${encodeURIComponent(feedbackBody(f))}`;
}
