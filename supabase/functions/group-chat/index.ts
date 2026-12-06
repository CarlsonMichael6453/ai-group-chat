// AI Group Chat server: chat API for the web app, AI replies, the MCP connector, and webhooks.
// Runs as a Supabase Edge Function. API keys come from Edge Function secrets (or are pasted in the
// app and stored server-side); they are never sent to the browser.
import postgres from 'postgres';
import type { Message, Participant, PublicParticipant, Room } from './lib/types.ts';
import { planResponders } from './lib/responders.ts';
import { buildTurns, cleanReply, systemPrompt } from './lib/history.ts';
import { callModel, ProviderError } from './lib/providers.ts';
import { handleMcpBody, type ChatService } from './lib/mcp.ts';
import { hmacHex, isSafeHttpsUrl, safeEqual, sha256Hex, slugify } from './lib/util.ts';

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined;

const sql = postgres(Deno.env.get('SUPABASE_DB_URL')!, { prepare: false, max: 4, idle_timeout: 20 });
const SUPABASE_URL = (Deno.env.get('SUPABASE_URL') ?? '').replace(/\/+$/, '');
const SELF_URL = `${SUPABASE_URL}/functions/v1/group-chat`;
const BUILT_IN = new Set(['claude', 'chatgpt', 'grok']);
const HISTORY_LIMIT = 40;

const CORS: Record<string, string> = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, PATCH, PUT, DELETE, OPTIONS',
  'access-control-allow-headers':
    'authorization, x-client-info, apikey, content-type, x-access-code, mcp-session-id, mcp-protocol-version, last-event-id',
  'access-control-expose-headers': 'mcp-session-id, mcp-protocol-version',
};

function json(data: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', ...CORS, ...extra } });
}

function background(p: Promise<unknown>) {
  const guarded = p.catch((e) => console.error('background task failed', e));
  if (typeof EdgeRuntime !== 'undefined') EdgeRuntime.waitUntil(guarded);
}

// ---------- settings ----------
let settingsCache: { at: number; values: Record<string, string> } | null = null;
async function settings(force = false): Promise<Record<string, string>> {
  if (!force && settingsCache && Date.now() - settingsCache.at < 30000) return settingsCache.values;
  const rows = await sql<{ key: string; value: string }[]>`select key, value from groupchat.settings`;
  const values = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  settingsCache = { at: Date.now(), values };
  return values;
}

async function checkHashed(settingKey: string, presented: string | null): Promise<boolean> {
  if (!presented) return false;
  const s = await settings();
  const expected = s[settingKey];
  if (!expected) return false;
  return safeEqual(await sha256Hex(presented.trim()), expected);
}

// ---------- data access ----------
const roomCols = sql`id, name, ai_banter, max_ai_turns, created_at`;
const msgCols = sql`id::int as id, room_id, sender_kind, sender_name, sender_id, text, chain_id::int as chain_id, created_at`;

async function getRoom(id: string): Promise<Room | null> {
  const [r] = await sql<Room[]>`select ${roomCols} from groupchat.rooms where id = ${id}`;
  return r ?? null;
}

async function participants(): Promise<Participant[]> {
  return await sql<Participant[]>`select * from groupchat.participants order by sort, created_at`;
}

async function savedKeys(): Promise<Record<string, string>> {
  const rows = await sql<{ participant_id: string; api_key: string }[]>`select participant_id, api_key from groupchat.provider_keys`;
  return Object.fromEntries(rows.map((r) => [r.participant_id, r.api_key]));
}

function keyFor(p: Participant, saved: Record<string, string>): { key: string | null; source: PublicParticipant['key_source'] } {
  const envKey = p.key_env ? Deno.env.get(p.key_env) : undefined;
  if (envKey && envKey.trim()) return { key: envKey.trim(), source: 'server-secret' };
  if (saved[p.id]) return { key: saved[p.id], source: 'saved-in-app' };
  return { key: null, source: null };
}

async function publicParticipants(): Promise<PublicParticipant[]> {
  const [ps, saved] = await Promise.all([participants(), savedKeys()]);
  return ps.map((p) => {
    const k = keyFor(p, saved);
    return { ...p, connected: !!k.key, key_source: k.source };
  });
}

async function broadcast(roomId: string, event: string, payload: unknown) {
  try {
    await sql`select realtime.send(${sql.json(payload as any)}::jsonb, ${event}, ${'groupchat:' + roomId}, false)`;
  } catch (e) {
    console.error('broadcast failed', e);
  }
}

async function sendWebhook(room: Room, msg: Message) {
  const s = await settings();
  const url = s.webhook_url;
  if (!url || msg.sender_kind === 'bot' || msg.sender_kind === 'system') return;
  const body = JSON.stringify({
    event: 'message.created',
    room: { id: room.id, name: room.name },
    message: { id: msg.id, sender: msg.sender_name, kind: msg.sender_kind, text: msg.text, at: msg.created_at },
    hint: 'Use the AI Group Chat connector: read_messages(room, since) then post_message(room, text, sender_name).',
  });
  const sig = s.webhook_secret ? await hmacHex(s.webhook_secret, body) : '';
  try {
    await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-groupchat-signature': `sha256=${sig}` },
      body,
      signal: AbortSignal.timeout(8000),
    });
  } catch (e) {
    console.error('webhook failed', e);
  }
}

async function insertMessage(input: {
  room_id: string;
  sender_kind: Message['sender_kind'];
  sender_name: string;
  sender_id?: string | null;
  text: string;
  chain_id?: number | null;
}): Promise<Message> {
  const [m] = await sql<Message[]>`
    insert into groupchat.messages (room_id, sender_kind, sender_name, sender_id, text, chain_id)
    values (${input.room_id}, ${input.sender_kind}, ${input.sender_name}, ${input.sender_id ?? null}, ${input.text}, ${input.chain_id ?? null})
    returning ${msgCols}`;
  return m;
}

async function systemNote(room: Room, text: string) {
  const m = await insertMessage({ room_id: room.id, sender_kind: 'system', sender_name: 'Chat', text });
  await broadcast(room.id, 'message', m);
}

/** Post a human or Grok Bot message and kick off AI replies. */
async function postFromPerson(input: { room_id: string; sender_kind: 'human' | 'bot'; sender_name: string; text: string }) {
  const room = await getRoom(input.room_id);
  if (!room) throw new Error('room not found');
  const [ins] = await sql<{ id: number }[]>`
    insert into groupchat.messages (room_id, sender_kind, sender_name, text)
    values (${room.id}, ${input.sender_kind}, ${input.sender_name}, ${input.text})
    returning id::int as id`;
  const [m] = await sql<Message[]>`
    update groupchat.messages set chain_id = id where id = ${ins.id} returning ${msgCols}`;
  await sql`insert into groupchat.chains (root_id, room_id) values (${m.id}, ${room.id}) on conflict do nothing`;
  await broadcast(room.id, 'message', m);
  background(sendWebhook(room, m));
  background(processMessage(m));
  return m;
}

/** Ask the right AIs to answer one message, one after another. */
async function processMessage(msg: Message) {
  const room = await getRoom(msg.room_id);
  if (!room || msg.chain_id == null) return;
  const [ps, saved] = await Promise.all([participants(), savedKeys()]);
  const plan = planResponders(msg, ps, room, (p) => !!keyFor(p, saved).key);
  for (const id of plan.notConnected) {
    const p = ps.find((x) => x.id === id)!;
    await systemNote(room, `${p.display_name} isn't connected yet. Add its API key in Settings → AIs to bring it in.`);
  }
  for (const id of plan.ids) {
    const p = ps.find((x) => x.id === id)!;
    const key = keyFor(p, saved).key!;
    // Skip if this AI already spoke after the message (it has effectively answered it).
    const [already] = await sql`select 1 from groupchat.messages where room_id = ${room.id} and sender_id = ${p.id} and id > ${msg.id} limit 1`;
    if (already) continue;
    const [reserved] = await sql<{ ai_count: number }[]>`
      update groupchat.chains set ai_count = ai_count + 1
      where root_id = ${msg.chain_id} and not stopped and ai_count < ${room.max_ai_turns}
      returning ai_count`;
    if (!reserved) {
      const [justStopped] = await sql`
        update groupchat.chains set stopped = true
        where root_id = ${msg.chain_id} and not stopped returning root_id`;
      if (justStopped) {
        await systemNote(room, `The AIs hit this round's limit of ${room.max_ai_turns} replies, so they're pausing. Send a message to keep going.`);
      }
      return;
    }
    await broadcast(room.id, 'typing', { id: p.id, name: p.display_name, on: true });
    const history = (await sql<Message[]>`
      select ${msgCols} from groupchat.messages where room_id = ${room.id} order by id desc limit ${HISTORY_LIMIT}`).reverse();
    const others = [...new Set(history.filter((h) => !(h.sender_kind === 'ai' && h.sender_id === p.id) && h.sender_kind !== 'system').map((h) => h.sender_name))];
    for (const q of ps) if (q.enabled && q.id !== p.id && !others.includes(q.display_name)) others.push(q.display_name);
    let reply: string;
    try {
      reply = cleanReply(await callModel(p, key, systemPrompt(p, room, others), buildTurns(history, p)), p);
    } catch (e) {
      await broadcast(room.id, 'typing', { id: p.id, name: p.display_name, on: false });
      const why = e instanceof ProviderError ? e.message : 'something went wrong.';
      console.error('model call failed', p.id, e);
      await systemNote(room, `${p.display_name} couldn't answer: ${why}`);
      continue;
    }
    const [chain] = await sql<{ stopped: boolean }[]>`select stopped from groupchat.chains where root_id = ${msg.chain_id}`;
    await broadcast(room.id, 'typing', { id: p.id, name: p.display_name, on: false });
    if (chain?.stopped) return; // someone pressed Stop while it was thinking
    const m = await insertMessage({
      room_id: room.id,
      sender_kind: 'ai',
      sender_name: p.display_name,
      sender_id: p.id,
      text: reply.slice(0, 20000),
      chain_id: msg.chain_id,
    });
    await broadcast(room.id, 'message', m);
    background(sendWebhook(room, m));
    // Let other AIs react to this reply in a fresh invocation (keeps each run short).
    background(triggerProcess(m.id));
  }
}

async function triggerProcess(messageId: number) {
  const s = await settings();
  await fetch(`${SELF_URL}/internal/process`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-internal-secret': s.internal_secret ?? '' },
    body: JSON.stringify({ message_id: messageId }),
    signal: AbortSignal.timeout(10000),
  }).catch((e) => console.error('self trigger failed', e));
}

async function findRoom(ref: string): Promise<Room | null> {
  const isUuid = /^[0-9a-f-]{36}$/i.test(ref);
  const [r] = isUuid
    ? await sql<Room[]>`select ${roomCols} from groupchat.rooms where id = ${ref}`
    : await sql<Room[]>`select ${roomCols} from groupchat.rooms where lower(name) = lower(${ref})`;
  return r ?? null;
}

async function createRoom(name: string): Promise<Room> {
  const existing = await findRoom(name);
  if (existing) return existing;
  const [r] = await sql<Room[]>`insert into groupchat.rooms (name) values (${name}) returning ${roomCols}`;
  return r;
}

async function listMessages(roomId: string, opts: { afterId?: number; since?: string; limit: number }): Promise<Message[]> {
  if (opts.afterId !== undefined) {
    return await sql<Message[]>`select ${msgCols} from groupchat.messages where room_id = ${roomId} and id > ${opts.afterId} order by id asc limit ${opts.limit}`;
  }
  if (opts.since) {
    return await sql<Message[]>`select ${msgCols} from groupchat.messages where room_id = ${roomId} and created_at > ${opts.since} order by id asc limit ${opts.limit}`;
  }
  return (await sql<Message[]>`select ${msgCols} from groupchat.messages where room_id = ${roomId} order by id desc limit ${opts.limit}`).reverse();
}

const service: ChatService = {
  listRooms: () => sql<Room[]>`select ${roomCols} from groupchat.rooms order by created_at`,
  findRoom,
  createRoom,
  listMessages,
  postMessage: (input) => postFromPerson(input),
  listParticipants: publicParticipants,
};

// ---------- HTTP ----------
class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

function str(v: unknown, max: number, field: string, required = true): string {
  if (v === undefined || v === null || v === '') {
    if (required) throw new HttpError(400, `${field} is required`);
    return '';
  }
  if (typeof v !== 'string') throw new HttpError(400, `${field} must be text`);
  const t = v.trim();
  if (required && !t) throw new HttpError(400, `${field} is required`);
  if (t.length > max) throw new HttpError(400, `${field} is too long`);
  return t;
}

async function readJson(req: Request): Promise<any> {
  try {
    return await req.json();
  } catch {
    throw new HttpError(400, 'Body must be JSON');
  }
}

async function bootstrap() {
  const s = await settings();
  return {
    rooms: await service.listRooms(),
    participants: await publicParticipants(),
    connector: { mcp_url: `${SELF_URL}/mcp`, webhook_url: s.webhook_url ?? '' },
  };
}

async function updateParticipant(id: string, b: any) {
  const [p] = await sql<Participant[]>`select * from groupchat.participants where id = ${id}`;
  if (!p) throw new HttpError(404, 'No such AI');
  const next: Partial<Participant> = {};
  if (b.display_name !== undefined) next.display_name = str(b.display_name, 40, 'Name');
  if (b.model !== undefined) next.model = str(b.model, 100, 'Model');
  if (b.emoji !== undefined) next.emoji = str(b.emoji, 8, 'Emoji');
  if (b.color !== undefined) {
    const c = str(b.color, 7, 'Color');
    if (!/^#[0-9a-f]{6}$/i.test(c)) throw new HttpError(400, 'Color must look like #aabbcc');
    next.color = c;
  }
  if (b.enabled !== undefined) next.enabled = !!b.enabled;
  if (b.auto_reply !== undefined) next.auto_reply = !!b.auto_reply;
  if (b.system_prompt !== undefined) next.system_prompt = str(b.system_prompt, 2000, 'Instructions', false) || null;
  if (b.base_url !== undefined && p.kind === 'openai_compatible') {
    const u = str(b.base_url, 300, 'Base URL').replace(/\/+$/, '');
    if (!isSafeHttpsUrl(u)) throw new HttpError(400, 'Base URL must be a public https:// address');
    next.base_url = u;
  }
  if (b.api_format !== undefined && p.kind !== 'anthropic') {
    if (!['chat', 'responses'].includes(b.api_format)) throw new HttpError(400, 'Format must be chat or responses');
    next.api_format = b.api_format;
  }
  const keys = Object.keys(next);
  if (keys.length) await sql`update groupchat.participants set ${sql(next as any, keys)} where id = ${id}`;
}

async function createParticipant(b: any) {
  const name = str(b.display_name, 40, 'Name');
  const base = str(b.base_url, 300, 'Base URL').replace(/\/+$/, '');
  if (!isSafeHttpsUrl(base)) throw new HttpError(400, 'Base URL must be a public https:// address');
  const model = str(b.model, 100, 'Model');
  const format = b.api_format === 'responses' ? 'responses' : 'chat';
  let id = slugify(name);
  const taken = new Set((await sql<{ id: string }[]>`select id from groupchat.participants`).map((r) => r.id));
  for (let i = 2; taken.has(id); i++) id = `${slugify(name).slice(0, 26)}-${i}`;
  await sql`insert into groupchat.participants (id, display_name, kind, api_format, model, base_url, key_env, emoji, color, auto_reply, sort)
    values (${id}, ${name}, 'openai_compatible', ${format}, ${model}, ${base}, null, ${str(b.emoji, 8, 'Emoji', false) || '🤖'}, '#6b7280', true, 100)`;
  if (typeof b.api_key === 'string' && b.api_key.trim()) {
    await sql`insert into groupchat.provider_keys (participant_id, api_key) values (${id}, ${b.api_key.trim()})`;
  }
  return id;
}

async function handleApi(req: Request, path: string): Promise<Response> {
  if (!(await checkHashed('access_code_sha256', req.headers.get('x-access-code')))) {
    await new Promise((r) => setTimeout(r, 400));
    return json({ error: 'Wrong access code' }, 401);
  }
  const m = req.method;
  let match: RegExpMatchArray | null;
  if (path === '/api/bootstrap' && m === 'GET') return json(await bootstrap());
  if (path === '/api/messages' && m === 'GET') {
    const u = new URL(req.url);
    const room = u.searchParams.get('room') ?? '';
    if (!(await getRoom(room))) throw new HttpError(404, 'No such room');
    const after = u.searchParams.get('after');
    return json({ messages: await listMessages(room, { afterId: after ? Number(after) : undefined, limit: after ? 200 : 100 }) });
  }
  if (path === '/api/messages' && m === 'POST') {
    const b = await readJson(req);
    const room = await getRoom(str(b.room, 60, 'room'));
    if (!room) throw new HttpError(404, 'No such room');
    const msg = await postFromPerson({ room_id: room.id, sender_kind: 'human', sender_name: str(b.sender_name, 60, 'Your name'), text: str(b.text, 8000, 'Message') });
    return json({ message: msg });
  }
  if (path === '/api/rooms' && m === 'POST') {
    const b = await readJson(req);
    return json({ room: await createRoom(str(b.name, 60, 'Room name')) });
  }
  if ((match = path.match(/^\/api\/rooms\/([0-9a-f-]{36})\/stop$/)) && m === 'POST') {
    const room = await getRoom(match[1]);
    if (!room) throw new HttpError(404, 'No such room');
    const b = await readJson(req).catch(() => ({}));
    const stopped = await sql`update groupchat.chains set stopped = true where room_id = ${room.id} and not stopped returning root_id`;
    await systemNote(room, `${(typeof b.sender_name === 'string' && b.sender_name.trim().slice(0, 60)) || 'Someone'} stopped the AIs. They'll answer again when someone sends a new message.`);
    return json({ stopped: stopped.length });
  }
  if ((match = path.match(/^\/api\/rooms\/([0-9a-f-]{36})$/)) && m === 'PATCH') {
    const b = await readJson(req);
    const next: Record<string, unknown> = {};
    if (b.ai_banter !== undefined) next.ai_banter = !!b.ai_banter;
    if (b.max_ai_turns !== undefined) {
      const n = Math.round(Number(b.max_ai_turns));
      if (!(n >= 1 && n <= 20)) throw new HttpError(400, 'AI reply limit must be 1-20');
      next.max_ai_turns = n;
    }
    if (b.name !== undefined) next.name = str(b.name, 60, 'Room name');
    const keys = Object.keys(next);
    if (keys.length) await sql`update groupchat.rooms set ${sql(next as any, keys)} where id = ${match[1]}`;
    await broadcast(match[1], 'room', {});
    return json({ room: await getRoom(match[1]) });
  }
  if (path === '/api/participants' && m === 'POST') {
    return json({ id: await createParticipant(await readJson(req)) });
  }
  if ((match = path.match(/^\/api\/participants\/([a-z0-9_-]+)$/))) {
    if (m === 'PATCH') {
      await updateParticipant(match[1], await readJson(req));
      return json({ participants: await publicParticipants() });
    }
    if (m === 'DELETE') {
      if (BUILT_IN.has(match[1])) throw new HttpError(400, 'Built-in AIs can be turned off but not deleted');
      await sql`delete from groupchat.participants where id = ${match[1]}`;
      return json({ participants: await publicParticipants() });
    }
  }
  if ((match = path.match(/^\/api\/participants\/([a-z0-9_-]+)\/key$/)) && m === 'PUT') {
    const b = await readJson(req);
    const key = typeof b.api_key === 'string' ? b.api_key.trim() : '';
    if (key.length > 500) throw new HttpError(400, 'That key is too long');
    const [p] = await sql`select id from groupchat.participants where id = ${match[1]}`;
    if (!p) throw new HttpError(404, 'No such AI');
    if (key) {
      await sql`insert into groupchat.provider_keys (participant_id, api_key) values (${match[1]}, ${key})
        on conflict (participant_id) do update set api_key = excluded.api_key, updated_at = now()`;
    } else {
      await sql`delete from groupchat.provider_keys where participant_id = ${match[1]}`;
    }
    return json({ participants: await publicParticipants() });
  }
  if (path === '/api/settings' && m === 'PUT') {
    const b = await readJson(req);
    if (b.webhook_url !== undefined) {
      const u = str(b.webhook_url, 500, 'Webhook URL', false);
      if (u && !isSafeHttpsUrl(u)) throw new HttpError(400, 'Webhook URL must be a public https:// address');
      if (u) await sql`insert into groupchat.settings (key, value) values ('webhook_url', ${u}) on conflict (key) do update set value = excluded.value`;
      else await sql`delete from groupchat.settings where key = 'webhook_url'`;
      await settings(true);
    }
    return json(await bootstrap());
  }
  if (path === '/api/feedback' && m === 'POST') {
    const b = await readJson(req);
    const rating = b.rating === undefined || b.rating === null ? null : Math.round(Number(b.rating));
    if (rating !== null && !(rating >= 1 && rating <= 5)) throw new HttpError(400, 'Rating must be 1-5');
    await sql`insert into groupchat.feedback (rating, message, sender_name) values (${rating}, ${str(b.message, 4000, 'Feedback', false) || null}, ${str(b.sender_name, 60, 'Name', false) || null})`;
    return json({ ok: true });
  }
  return json({ error: 'Not found' }, 404);
}

async function handleMcp(req: Request): Promise<Response> {
  const auth = req.headers.get('authorization') ?? '';
  const token = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7) : null;
  if (!(await checkHashed('mcp_token_sha256', token))) {
    await new Promise((r) => setTimeout(r, 400));
    return json({ jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Unauthorized: send Authorization: Bearer <token>' } }, 401, {
      'www-authenticate': 'Bearer realm="ai-group-chat"',
    });
  }
  if (req.method === 'GET' || req.method === 'DELETE') {
    // Stateless server: no server-initiated stream and no sessions to end.
    return new Response(null, { status: 405, headers: { ...CORS, allow: 'POST' } });
  }
  if (req.method !== 'POST') return new Response(null, { status: 405, headers: { ...CORS, allow: 'POST' } });
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, 400);
  }
  const out = await handleMcpBody(service, body);
  if (out === null) return new Response(null, { status: 202, headers: CORS });
  return json(out);
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  const url = new URL(req.url);
  const idx = url.pathname.indexOf('/group-chat');
  const path = (idx >= 0 ? url.pathname.slice(idx + '/group-chat'.length) : url.pathname).replace(/\/+$/, '') || '/';
  try {
    if (path === '/' || path === '/health') return json({ ok: true, app: 'ai-group-chat', mcp: `${SELF_URL}/mcp` });
    if (path === '/mcp') return await handleMcp(req);
    if (path === '/internal/process' && req.method === 'POST') {
      const s = await settings();
      if (!s.internal_secret || !safeEqual(req.headers.get('x-internal-secret') ?? '', s.internal_secret)) return json({ error: 'forbidden' }, 403);
      const { message_id } = await req.json();
      const [m] = await sql<Message[]>`select ${msgCols} from groupchat.messages where id = ${Number(message_id)}`;
      if (m) background(processMessage(m));
      return json({ ok: true }, 202);
    }
    if (path.startsWith('/api/')) return await handleApi(req, path);
    return json({ error: 'Not found' }, 404);
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status);
    console.error('request failed', e);
    return json({ error: 'Server error. Please try again.' }, 500);
  }
});

