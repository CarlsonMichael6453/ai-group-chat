import type { Message, Participant, Room } from './types.ts';
import { mentionedParticipantIds } from './mentions.ts';

export interface ResponderPlan {
  /** AIs that should try to reply, in order. */
  ids: string[];
  /** Mentioned AIs that have no key yet (the app posts a friendly note). */
  notConnected: string[];
}

/**
 * Decide which AIs answer a new message.
 * - Humans and Grok Bots (via the connector): mentioned AIs + AIs with auto-reply on.
 * - AI messages: only AIs they @mention, plus auto-reply AIs when the room has "AI banter" on.
 * - Nobody answers system notes, and an AI never answers itself.
 */
export function planResponders(
  msg: Pick<Message, 'sender_kind' | 'sender_id' | 'text'>,
  participants: Participant[],
  room: Pick<Room, 'ai_banter'>,
  isConnected: (p: Participant) => boolean,
): ResponderPlan {
  if (msg.sender_kind === 'system') return { ids: [], notConnected: [] };
  const enabled = participants.filter((p) => p.enabled).sort((a, b) => a.sort - b.sort);
  const mentioned = new Set(mentionedParticipantIds(msg.text, enabled));
  const fromAi = msg.sender_kind === 'ai';
  const chosen: Participant[] = [];
  const notConnected: string[] = [];
  for (const p of enabled) {
    if (fromAi && p.id === msg.sender_id) continue;
    const wantsAuto = p.auto_reply && (!fromAi || room.ai_banter);
    const isMentioned = mentioned.has(p.id);
    if (!isMentioned && !wantsAuto) continue;
    if (!isConnected(p)) {
      if (isMentioned && !fromAi) notConnected.push(p.id);
      continue;
    }
    chosen.push(p);
  }
  return { ids: chosen.map((p) => p.id), notConnected };
}

/** True when another AI reply is still allowed in this chain. */
export function chainHasRoom(aiCount: number, maxAiTurns: number, stopped: boolean): boolean {
  return !stopped && aiCount < maxAiTurns;
}
