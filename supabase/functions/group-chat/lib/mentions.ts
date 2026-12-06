import type { Participant } from './types.ts';

/** Handle people type after "@": display name without spaces, lowercased. */
export function handleFor(p: Pick<Participant, 'id' | 'display_name'>): string {
  return p.display_name.replace(/\s+/g, '').toLowerCase();
}

const MENTION_RE = /(^|[^a-z0-9_])@([a-z0-9_.-]+)/gi;

/** All lowercased @handles in a message. */
export function extractMentions(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(MENTION_RE)) {
    out.add(m[2].toLowerCase().replace(/[.\-]+$/, ''));
  }
  return [...out];
}

/** Participant ids mentioned in text. "@all" / "@everyone" mention every enabled AI. */
export function mentionedParticipantIds(text: string, participants: Participant[]): string[] {
  const handles = extractMentions(text);
  if (handles.length === 0) return [];
  const all = handles.includes('all') || handles.includes('everyone');
  return participants
    .filter((p) => p.enabled && (all || handles.includes(handleFor(p)) || handles.includes(p.id.toLowerCase())))
    .map((p) => p.id);
}
