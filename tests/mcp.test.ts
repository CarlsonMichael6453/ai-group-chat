import { describe, expect, it } from 'vitest';
import { handleMcpBody, type ChatService } from '../supabase/functions/group-chat/lib/mcp.ts';
import type { Message, Room } from '../supabase/functions/group-chat/lib/types.ts';
import { ai, msg } from './fixtures';

function fakeService() {
  const rooms: Room[] = [{ id: '11111111-1111-1111-1111-111111111111', name: 'Main room', ai_banter: false, max_ai_turns: 6 }];
  const messages: Message[] = [msg({ id: 1, room_id: rooms[0].id, text: 'first' }), msg({ id: 2, room_id: rooms[0].id, text: 'second' })];
  const svc: ChatService = {
    listRooms: async () => rooms,
    findRoom: async (ref) => rooms.find((r) => r.id === ref || r.name.toLowerCase() === ref.toLowerCase()) ?? null,
    createRoom: async (name) => {
      const r = { id: `room-${rooms.length}`, name, ai_banter: false, max_ai_turns: 6 };
      rooms.push(r);
      return r;
    },
    listMessages: async (roomId, o) =>
      messages.filter((m) => m.room_id === roomId && (o.afterId === undefined || m.id > o.afterId) && (!o.since || m.created_at > o.since)).slice(-o.limit),
    postMessage: async (input) => {
      const m = msg({ id: messages.length + 1, ...input, chain_id: messages.length + 1 });
      messages.push(m);
      return m;
    },
    listParticipants: async () => [{ ...ai('claude', 'Claude', { auto_reply: true }), connected: false, key_source: null }],
  };
  return { svc, messages };
}

const rpc = (method: string, params?: unknown, id: number | undefined = 1) => ({ jsonrpc: '2.0', id, method, params });
const textOf = (r: any) => JSON.parse(r.result.content[0].text);

describe('MCP connector', () => {
  it('initializes and echoes a supported protocol version', async () => {
    const { svc } = fakeService();
    const r: any = await handleMcpBody(svc, rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } }));
    expect(r.result.protocolVersion).toBe('2025-03-26');
    expect(r.result.capabilities.tools).toBeDefined();
    expect(r.result.serverInfo.name).toBe('ai-group-chat');
  });
  it('falls back to a version it supports', async () => {
    const { svc } = fakeService();
    const r: any = await handleMcpBody(svc, rpc('initialize', { protocolVersion: '1999-01-01' }));
    expect(r.result.protocolVersion).toBe('2025-06-18');
  });
  it('returns nothing for notifications (HTTP 202)', async () => {
    const { svc } = fakeService();
    expect(await handleMcpBody(svc, { jsonrpc: '2.0', method: 'notifications/initialized' })).toBeNull();
  });
  it('lists the tools', async () => {
    const { svc } = fakeService();
    const r: any = await handleMcpBody(svc, rpc('tools/list'));
    expect(r.result.tools.map((t: any) => t.name)).toEqual(['list_rooms', 'read_messages', 'post_message', 'list_participants', 'create_room']);
    for (const t of r.result.tools) expect(t.inputSchema.type).toBe('object');
  });
  it('list_rooms, read_messages with since, and post_message', async () => {
    const { svc, messages } = fakeService();
    expect(textOf(await handleMcpBody(svc, rpc('tools/call', { name: 'list_rooms', arguments: {} })))[0].name).toBe('Main room');
    const read = textOf(await handleMcpBody(svc, rpc('tools/call', { name: 'read_messages', arguments: { room: 'main room', since: 1 } })));
    expect(read.messages.map((m: any) => m.text)).toEqual(['second']);
    expect(read.last_id).toBe(2);
    const posted = textOf(await handleMcpBody(svc, rpc('tools/call', { name: 'post_message', arguments: { room: 'Main room', text: 'Hi from a bot', sender_name: 'Mobile App Boss' } })));
    expect(posted.posted.sender).toBe('Mobile App Boss');
    expect(messages[messages.length - 1]).toMatchObject({ sender_kind: 'bot', text: 'Hi from a bot' });
  });
  it('reports bad input as a tool error, not a crash', async () => {
    const { svc } = fakeService();
    const r: any = await handleMcpBody(svc, rpc('tools/call', { name: 'post_message', arguments: { room: 'Nope', text: 'x', sender_name: 'y' } }));
    expect(r.result.isError).toBe(true);
    expect(r.result.content[0].text).toContain('No room called "Nope"');
    const r2: any = await handleMcpBody(svc, rpc('tools/call', { name: 'read_messages', arguments: { room: 'Main room', since: 'yesterday-ish' } }));
    expect(r2.result.isError).toBe(true);
  });
  it('unknown tool and method give JSON-RPC errors', async () => {
    const { svc } = fakeService();
    expect(((await handleMcpBody(svc, rpc('tools/call', { name: 'nope' }))) as any).error.code).toBe(-32602);
    expect(((await handleMcpBody(svc, rpc('nope/method'))) as any).error.code).toBe(-32601);
  });
  it('handles batches', async () => {
    const { svc } = fakeService();
    const r = (await handleMcpBody(svc, [rpc('ping', undefined, 1), { jsonrpc: '2.0', method: 'notifications/initialized' }, rpc('tools/list', undefined, 2)])) as any[];
    expect(r.map((x) => x.id)).toEqual([1, 2]);
  });
  it('list_participants shows connection status and the @mention', async () => {
    const { svc } = fakeService();
    const r = textOf(await handleMcpBody(svc, rpc('tools/call', { name: 'list_participants', arguments: {} })));
    expect(r[0]).toMatchObject({ name: 'Claude', mention: '@Claude', connected: false, auto_reply: true });
  });
});
