import type { Message, Participant } from '../supabase/functions/group-chat/lib/types.ts';

export function ai(id: string, name: string, over: Partial<Participant> = {}): Participant {
  return {
    id,
    display_name: name,
    kind: 'openai_compatible',
    api_format: 'chat',
    model: 'm',
    base_url: 'https://api.example.com/v1',
    key_env: null,
    emoji: '🤖',
    color: '#000000',
    enabled: true,
    auto_reply: false,
    sort: 1,
    system_prompt: null,
    ...over,
  };
}

let next = 1;
export function msg(over: Partial<Message>): Message {
  return {
    id: next++,
    room_id: 'r1',
    sender_kind: 'human',
    sender_name: 'Michael',
    sender_id: null,
    text: 'hi',
    chain_id: 1,
    created_at: new Date().toISOString(),
    ...over,
  };
}
