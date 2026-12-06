import { FUNCTION_URL } from './config';
import type { Message, PublicParticipant, Room } from '../supabase/functions/group-chat/lib/types.ts';

export type { Message, PublicParticipant, Room };

export interface Bootstrap {
  rooms: Room[];
  participants: PublicParticipant[];
  connector: { mcp_url: string; webhook_url: string };
}

export class ApiError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

export class Api {
  constructor(private code: string) {}

  private async req<T>(path: string, init: RequestInit = {}): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${FUNCTION_URL}${path}`, {
        ...init,
        headers: { 'content-type': 'application/json', 'x-access-code': this.code, ...(init.headers ?? {}) },
      });
    } catch {
      throw new ApiError("Can't reach the chat server. Check your connection.", 0);
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(data.error ?? `Error ${res.status}`, res.status);
    return data as T;
  }

  bootstrap() {
    return this.req<Bootstrap>('/api/bootstrap');
  }
  messages(room: string, after?: number) {
    const q = new URLSearchParams({ room });
    if (after) q.set('after', String(after));
    return this.req<{ messages: Message[] }>(`/api/messages?${q}`);
  }
  post(room: string, text: string, sender_name: string) {
    return this.req<{ message: Message }>('/api/messages', { method: 'POST', body: JSON.stringify({ room, text, sender_name }) });
  }
  createRoom(name: string) {
    return this.req<{ room: Room }>('/api/rooms', { method: 'POST', body: JSON.stringify({ name }) });
  }
  updateRoom(id: string, patch: Partial<Pick<Room, 'ai_banter' | 'max_ai_turns' | 'name'>>) {
    return this.req<{ room: Room }>(`/api/rooms/${id}`, { method: 'PATCH', body: JSON.stringify(patch) });
  }
  stop(id: string, sender_name: string) {
    return this.req<{ stopped: number }>(`/api/rooms/${id}/stop`, { method: 'POST', body: JSON.stringify({ sender_name }) });
  }
  updateParticipant(id: string, patch: Record<string, unknown>) {
    return this.req<{ participants: PublicParticipant[] }>(`/api/participants/${id}`, { method: 'PATCH', body: JSON.stringify(patch) });
  }
  addParticipant(body: Record<string, unknown>) {
    return this.req<{ id: string }>('/api/participants', { method: 'POST', body: JSON.stringify(body) });
  }
  deleteParticipant(id: string) {
    return this.req<{ participants: PublicParticipant[] }>(`/api/participants/${id}`, { method: 'DELETE' });
  }
  saveKey(id: string, api_key: string) {
    return this.req<{ participants: PublicParticipant[] }>(`/api/participants/${id}/key`, { method: 'PUT', body: JSON.stringify({ api_key }) });
  }
  saveSettings(body: { webhook_url?: string }) {
    return this.req<Bootstrap>('/api/settings', { method: 'PUT', body: JSON.stringify(body) });
  }
  feedback(rating: number | null, message: string, sender_name: string) {
    return this.req<{ ok: true }>('/api/feedback', { method: 'POST', body: JSON.stringify({ rating, message, sender_name }) });
  }
}
