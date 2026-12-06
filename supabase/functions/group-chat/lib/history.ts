import type { Message, Participant, Room } from './types.ts';
import { handleFor } from './mentions.ts';

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

export function systemPrompt(me: Participant, room: Pick<Room, 'name'>, others: string[]): string {
  const base =
    `You are ${me.display_name}, one participant in a casual group chat room called "${room.name}". ` +
    `Other people in the room: ${others.join(', ') || 'nobody yet'}. ` +
    `Messages from others are shown as "Name: text". Reply only as yourself, in plain conversational text, ` +
    `and do not start your reply with your own name. Keep replies short (usually 1-4 sentences) unless someone asks for detail. ` +
    `You can address another participant by writing @Name (for example @${handleFor({ id: 'x', display_name: others[0] ?? 'Michael' })}); ` +
    `only do that when you actually want their answer, because it asks them to reply.`;
  return me.system_prompt ? `${base}\n\nExtra instructions: ${me.system_prompt}` : base;
}

/**
 * Turn room history into alternating user/assistant turns from one AI's point of view.
 * Its own messages become "assistant"; everyone else's become "user" lines prefixed with the name.
 * Consecutive turns with the same role are merged, and the result always ends with a user turn.
 */
export function buildTurns(history: Message[], me: Pick<Participant, 'id'>, maxChars = 60000): ChatTurn[] {
  const turns: ChatTurn[] = [];
  for (const m of history) {
    const mine = m.sender_kind === 'ai' && m.sender_id === me.id;
    const role: ChatTurn['role'] = mine ? 'assistant' : 'user';
    const content = mine ? m.text : `${m.sender_name}${m.sender_kind === 'system' ? ' (app note)' : ''}: ${m.text}`;
    const last = turns[turns.length - 1];
    if (last && last.role === role) last.content += `\n\n${content}`;
    else turns.push({ role, content });
  }
  // Trim oldest turns to stay within a rough size budget.
  let total = turns.reduce((n, t) => n + t.content.length, 0);
  while (turns.length > 1 && total > maxChars) {
    total -= turns.shift()!.content.length;
  }
  while (turns.length && turns[0].role === 'assistant') turns.shift();
  while (turns.length && turns[turns.length - 1].role === 'assistant') turns.pop();
  return turns;
}

/** Remove a leading "Claude:" style prefix if a model adds its own name anyway. */
export function cleanReply(text: string, me: Pick<Participant, 'display_name'>): string {
  const t = text.trim();
  const prefix = new RegExp(`^\\**${me.display_name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\**\\s*:\\s*`, 'i');
  return t.replace(prefix, '').trim();
}
