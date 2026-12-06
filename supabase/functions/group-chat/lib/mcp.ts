import type { Message, PublicParticipant, Room } from './types.ts';

/** The parts of the chat service the connector needs. */
export interface ChatService {
  listRooms(): Promise<Room[]>;
  findRoom(ref: string): Promise<Room | null>;
  createRoom(name: string): Promise<Room>;
  listMessages(roomId: string, opts: { afterId?: number; since?: string; limit: number }): Promise<Message[]>;
  postMessage(input: { room_id: string; sender_kind: 'bot'; sender_name: string; text: string }): Promise<Message>;
  listParticipants(): Promise<PublicParticipant[]>;
}

export const SUPPORTED_PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
export const SERVER_INFO = { name: 'ai-group-chat', title: 'AI Group Chat', version: '1.0.0' };

export const TOOLS = [
  {
    name: 'list_rooms',
    title: 'List chat rooms',
    description: 'List the group chat rooms (id and name).',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'read_messages',
    title: 'Read messages',
    description:
      'Read recent messages in a room, oldest first. Pass `since` as the last message id you saw (number) or an ISO timestamp to get only newer messages.',
    inputSchema: {
      type: 'object',
      properties: {
        room: { type: 'string', description: 'Room name or id, e.g. "Main room".' },
        since: { type: ['string', 'number'], description: 'Optional: last seen message id, or an ISO 8601 timestamp.' },
        limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Max messages (default 50).' },
      },
      required: ['room'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'post_message',
    title: 'Post a message',
    description:
      'Post a message to a room as yourself. Use @Claude, @ChatGPT, @Grok, @Muse (or @all) to ask an AI to answer. AIs with auto-reply on may answer anyway.',
    inputSchema: {
      type: 'object',
      properties: {
        room: { type: 'string', description: 'Room name or id.' },
        text: { type: 'string', minLength: 1, maxLength: 8000 },
        sender_name: { type: 'string', minLength: 1, maxLength: 60, description: 'Your name as shown in the chat, e.g. "Mobile App Boss".' },
      },
      required: ['room', 'text', 'sender_name'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_participants',
    title: 'List AI participants',
    description: 'List the AIs in the chat, whether each is connected (has a key), and whether auto-reply is on.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'create_room',
    title: 'Create a room',
    description: 'Create a new chat room, or return the existing one with that name.',
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string', minLength: 1, maxLength: 60 } },
      required: ['name'],
      additionalProperties: false,
    },
  },
];

type JsonRpcId = string | number | null;
interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: JsonRpcId;
  method: string;
  params?: any;
}

function ok(id: JsonRpcId, result: unknown) {
  return { jsonrpc: '2.0', id, result };
}
function err(id: JsonRpcId, code: number, message: string) {
  return { jsonrpc: '2.0', id, error: { code, message } };
}
function toolText(data: unknown, isError = false) {
  return { content: [{ type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data, null, 2) }], isError };
}

function slimMessage(m: Message) {
  return { id: m.id, sender: m.sender_name, kind: m.sender_kind, text: m.text, at: m.created_at };
}

async function requireRoom(svc: ChatService, ref: unknown): Promise<Room> {
  if (typeof ref !== 'string' || !ref.trim()) throw new UserError('`room` is required.');
  const room = await svc.findRoom(ref.trim());
  if (!room) {
    const names = (await svc.listRooms()).map((r) => r.name).join(', ');
    throw new UserError(`No room called "${ref}". Rooms: ${names}`);
  }
  return room;
}

export class UserError extends Error {}

async function callTool(svc: ChatService, name: string, args: any) {
  args = args ?? {};
  switch (name) {
    case 'list_rooms':
      return toolText((await svc.listRooms()).map((r) => ({ id: r.id, name: r.name })));
    case 'read_messages': {
      const room = await requireRoom(svc, args.room);
      const limit = Math.min(Math.max(Number(args.limit ?? 50) || 50, 1), 200);
      const opts: { afterId?: number; since?: string; limit: number } = { limit };
      if (args.since !== undefined && args.since !== null && args.since !== '') {
        const n = Number(args.since);
        if (Number.isFinite(n) && String(args.since).trim() !== '') opts.afterId = n;
        else if (!Number.isNaN(Date.parse(String(args.since)))) opts.since = new Date(String(args.since)).toISOString();
        else throw new UserError('`since` must be a message id or an ISO timestamp.');
      }
      const msgs = await svc.listMessages(room.id, opts);
      return toolText({ room: room.name, messages: msgs.map(slimMessage), last_id: msgs.length ? msgs[msgs.length - 1].id : null });
    }
    case 'post_message': {
      const room = await requireRoom(svc, args.room);
      const text = typeof args.text === 'string' ? args.text.trim() : '';
      const sender = typeof args.sender_name === 'string' ? args.sender_name.trim() : '';
      if (!text) throw new UserError('`text` is required.');
      if (!sender) throw new UserError('`sender_name` is required.');
      if (text.length > 8000) throw new UserError('`text` is too long (max 8000 characters).');
      const msg = await svc.postMessage({ room_id: room.id, sender_kind: 'bot', sender_name: sender.slice(0, 60), text });
      return toolText({ posted: slimMessage(msg), room: room.name });
    }
    case 'list_participants':
      return toolText(
        (await svc.listParticipants()).map((p) => ({
          name: p.display_name,
          mention: '@' + p.display_name.replace(/\s+/g, ''),
          connected: p.connected,
          auto_reply: p.auto_reply,
          enabled: p.enabled,
          model: p.model,
        })),
      );
    case 'create_room': {
      const nm = typeof args.name === 'string' ? args.name.trim() : '';
      if (!nm || nm.length > 60) throw new UserError('`name` must be 1-60 characters.');
      const r = await svc.createRoom(nm);
      return toolText({ id: r.id, name: r.name });
    }
    default:
      return null;
  }
}

async function handleOne(svc: ChatService, req: JsonRpcRequest): Promise<object | null> {
  const id = req.id ?? null;
  const isNotification = req.id === undefined;
  if (!req || req.jsonrpc !== '2.0' || typeof req.method !== 'string') {
    return isNotification ? null : err(id, -32600, 'Invalid Request');
  }
  switch (req.method) {
    case 'initialize': {
      const asked = req.params?.protocolVersion;
      const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(asked) ? asked : SUPPORTED_PROTOCOL_VERSIONS[1];
      return ok(id, {
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions:
          'Shared group chat with Michael, his Grok Bots, Claude, ChatGPT, Grok and Muse. Use read_messages to catch up, then post_message with your own name as sender_name.',
      });
    }
    case 'ping':
      return ok(id, {});
    case 'tools/list':
      return ok(id, { tools: TOOLS });
    case 'tools/call': {
      const name = req.params?.name;
      try {
        const result = await callTool(svc, name, req.params?.arguments);
        if (result === null) return err(id, -32602, `Unknown tool: ${name}`);
        return ok(id, result);
      } catch (e) {
        if (e instanceof UserError) return ok(id, toolText(e.message, true));
        console.error('tool error', e);
        return ok(id, toolText('Something went wrong on the chat server. Try again.', true));
      }
    }
    case 'resources/list':
      return ok(id, { resources: [] });
    case 'prompts/list':
      return ok(id, { prompts: [] });
    default:
      if (isNotification) return null;
      return err(id, -32601, `Method not found: ${req.method}`);
  }
}

/**
 * Handle one Streamable HTTP POST body (a single JSON-RPC message or a batch).
 * Returns null when nothing needs to be sent back (only notifications) -> HTTP 202.
 */
export async function handleMcpBody(svc: ChatService, body: unknown): Promise<object | object[] | null> {
  if (Array.isArray(body)) {
    const out = (await Promise.all(body.map((b) => handleOne(svc, b)))).filter((x): x is object => x !== null);
    return out.length ? out : null;
  }
  if (!body || typeof body !== 'object') return err(null, -32700, 'Parse error');
  return handleOne(svc, body as JsonRpcRequest);
}
