export type SenderKind = 'human' | 'ai' | 'bot' | 'system';

export interface Room {
  id: string;
  name: string;
  ai_banter: boolean;
  max_ai_turns: number;
  created_at?: string;
}

export interface Participant {
  id: string;
  display_name: string;
  kind: 'anthropic' | 'openai' | 'xai' | 'openai_compatible';
  api_format: 'chat' | 'responses' | 'messages';
  model: string;
  base_url: string | null;
  key_env: string | null;
  emoji: string;
  color: string;
  enabled: boolean;
  auto_reply: boolean;
  sort: number;
  system_prompt: string | null;
}

/** What the browser and connectors see about an AI (never includes a key). */
export interface PublicParticipant extends Participant {
  connected: boolean;
  key_source: 'server-secret' | 'saved-in-app' | null;
}

export interface Message {
  id: number;
  room_id: string;
  sender_kind: SenderKind;
  sender_name: string;
  sender_id: string | null;
  text: string;
  chain_id: number | null;
  created_at: string;
}
