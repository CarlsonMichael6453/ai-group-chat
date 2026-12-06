import './styles.css';
import { createClient, type RealtimeChannel } from '@supabase/supabase-js';
import { Api, ApiError, type Bootstrap, type Message, type PublicParticipant, type Room } from './api';
import { APP_VERSION, FEEDBACK_EMAIL, SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from './config';
import { colorFor, escapeHtml, initials, renderText, timeLabel } from './lib/format';
import { buildFeedbackMailto } from './lib/feedback';
import { finish, parseState, recordMessageSent, shouldAskForReview, snooze, type ReviewState } from './lib/review';

const LS = { code: 'agc.code', name: 'agc.name', room: 'agc.room', review: 'agc.review' };
const MUSE_PRESET = { display_name: 'Muse', base_url: 'https://api.meta.ai/v1', model: 'muse-spark-1.3', api_format: 'chat', emoji: '🎨' };

const app = document.getElementById('app')!;
const realtime = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });

let api: Api;
let myName = localStorage.getItem(LS.name) || '';
let data: Bootstrap;
let room: Room;
let messages: Message[] = [];
let lastId = 0;
let channel: RealtimeChannel | null = null;
let live = false;
let pollTimer: number | undefined;
const typing = new Map<string, string>();
let review: ReviewState = parseState(localStorage.getItem(LS.review), Date.now());

function h(tag: string, attrs: Record<string, string> = {}, html = ''): HTMLElement {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  el.innerHTML = html;
  return el;
}

function toast(text: string, ms = 3500) {
  const t = h('div', { class: 'toast', role: 'status' }, escapeHtml(text));
  document.body.appendChild(t);
  setTimeout(() => t.remove(), ms);
}

function saveReview() {
  localStorage.setItem(LS.review, JSON.stringify(review));
}

// ---------------- sign-in gate ----------------
function codeFromUrl(): string | null {
  const m = location.hash.match(/code=([^&]+)/);
  if (!m) return null;
  history.replaceState(null, '', location.pathname + location.search);
  return decodeURIComponent(m[1]);
}

function showGate(error = '') {
  app.innerHTML = '';
  const card = h(
    'form',
    { class: 'gate' },
    `<img src="./icon.svg" alt="" class="gate-icon">
     <h1>AI Group Chat</h1>
     <p class="muted">One room for you, your Grok Bots, Claude, ChatGPT, Grok and Muse.</p>
     <label>Access code<input name="code" type="password" autocomplete="current-password" required placeholder="From your Grok Bot"></label>
     <label>Your name in the chat<input name="name" required maxlength="40" value="${escapeHtml(myName || 'Michael')}"></label>
     <p class="error" role="alert">${escapeHtml(error)}</p>
     <button class="primary" type="submit">Enter chat</button>`,
  );
  card.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(card as HTMLFormElement);
    const code = String(fd.get('code') || '').trim();
    myName = String(fd.get('name') || '').trim() || 'Michael';
    localStorage.setItem(LS.name, myName);
    await start(code);
  });
  app.appendChild(card);
}

async function start(code: string) {
  api = new Api(code);
  try {
    data = await api.bootstrap();
  } catch (e) {
    localStorage.removeItem(LS.code);
    showGate(e instanceof ApiError && e.status === 401 ? 'That access code didn\u2019t work.' : (e as Error).message);
    return;
  }
  localStorage.setItem(LS.code, code);
  if (!myName) {
    myName = 'Michael';
    localStorage.setItem(LS.name, myName);
  }
  const saved = localStorage.getItem(LS.room);
  room = data.rooms.find((r) => r.id === saved) ?? data.rooms[0];
  renderShell();
  await openRoom(room);
}

// ---------------- main layout ----------------
function renderShell() {
  app.innerHTML = `
    <div class="chat">
      <header class="top">
        <button class="room-btn" id="roomBtn" aria-label="Switch room"><span id="roomName"></span> <span class="chev">▾</span></button>
        <div class="top-actions">
          <button class="stop" id="stopBtn" title="Stop the AIs from replying">■ Stop AIs</button>
          <button class="icon-btn" id="settingsBtn" aria-label="Settings">⚙︎</button>
        </div>
      </header>
      <div class="people" id="people" aria-label="Who's in the room"></div>
      <main class="messages" id="messages" aria-live="polite"></main>
      <div class="typing" id="typing"></div>
      <div class="mention-bar" id="mentionBar"></div>
      <form class="composer" id="composer">
        <textarea id="input" rows="1" placeholder="Message… (@Claude to ask one AI)" enterkeyhint="send" maxlength="8000"></textarea>
        <button class="send" type="submit" aria-label="Send">➤</button>
      </form>
    </div>`;
  document.getElementById('roomBtn')!.onclick = showRooms;
  document.getElementById('settingsBtn')!.onclick = showSettings;
  document.getElementById('stopBtn')!.onclick = stopAis;
  const input = document.getElementById('input') as HTMLTextAreaElement;
  const form = document.getElementById('composer') as HTMLFormElement;
  input.addEventListener('input', () => autosize(input));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !('ontouchstart' in window)) {
      e.preventDefault();
      form.requestSubmit();
    }
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    autosize(input);
    try {
      const { message } = await api.post(room.id, text, myName);
      addMessages([message]);
      review = recordMessageSent(review);
      saveReview();
      maybeAskForReview();
    } catch (err) {
      input.value = text;
      toast((err as Error).message);
    }
  });
  renderPeople();
}

function autosize(t: HTMLTextAreaElement) {
  t.style.height = 'auto';
  t.style.height = Math.min(t.scrollHeight, 160) + 'px';
}

function avatar(name: string, kind: Message['sender_kind'], p?: PublicParticipant): string {
  if (p) return `<div class="avatar" style="background:${p.color}">${escapeHtml(p.emoji)}</div>`;
  if (kind === 'bot') return `<div class="avatar bot" style="background:${colorFor(name)}" title="Grok Bot">🤖</div>`;
  return `<div class="avatar" style="background:${colorFor(name)}">${escapeHtml(initials(name))}</div>`;
}

function renderPeople() {
  const el = document.getElementById('people')!;
  el.innerHTML = data.participants
    .filter((p) => p.enabled)
    .map(
      (p) => `<span class="chip ${p.connected ? 'on' : 'off'}" title="${p.connected ? 'Connected' : 'Not connected yet'}">
        <span class="dot"></span>${escapeHtml(p.emoji)} ${escapeHtml(p.display_name)}
        ${p.connected ? (p.auto_reply ? '<small>auto</small>' : '<small>@ only</small>') : '<small>not connected yet</small>'}</span>`,
    )
    .join('');
  const bar = document.getElementById('mentionBar')!;
  bar.innerHTML = data.participants
    .filter((p) => p.enabled)
    .map((p) => `<button type="button" data-h="@${escapeHtml(p.display_name.replace(/\s+/g, ''))} ">@${escapeHtml(p.display_name)}</button>`)
    .join('') + '<button type="button" data-h="@all ">@all</button>';
  bar.querySelectorAll('button').forEach((b) => {
    b.addEventListener('click', () => {
      const input = document.getElementById('input') as HTMLTextAreaElement;
      const insert = b.getAttribute('data-h')!;
      input.value = input.value && !input.value.endsWith(' ') ? `${input.value} ${insert}` : input.value + insert;
      input.focus();
      autosize(input);
    });
  });
}

function messageHtml(m: Message): string {
  if (m.sender_kind === 'system') return `<div class="note" data-id="${m.id}">${renderText(m.text)}</div>`;
  const p = m.sender_kind === 'ai' ? data.participants.find((x) => x.id === m.sender_id) : undefined;
  const mine = m.sender_kind === 'human' && m.sender_name === myName;
  const tag = m.sender_kind === 'ai' ? '<span class="tag">AI</span>' : m.sender_kind === 'bot' ? '<span class="tag bot">Grok Bot</span>' : '';
  return `<div class="msg ${mine ? 'mine' : ''}" data-id="${m.id}">
      ${mine ? '' : avatar(m.sender_name, m.sender_kind, p)}
      <div class="bubble-wrap">
        <div class="meta">${mine ? '' : `<b>${escapeHtml(m.sender_name)}</b>${tag}`}<time>${timeLabel(m.created_at)}</time></div>
        <div class="bubble">${renderText(m.text)}</div>
      </div>
    </div>`;
}

function renderMessages() {
  const el = document.getElementById('messages')!;
  if (!messages.length) {
    el.innerHTML = `<div class="empty"><p>Say hi to get things going.</p><p class="muted">AIs with auto-reply on answer every message. Type @Claude, @ChatGPT, @Grok or @Muse to ask just one, or @all for everyone.</p></div>`;
    return;
  }
  el.innerHTML = messages.map(messageHtml).join('');
  el.scrollTop = el.scrollHeight;
}

function addMessages(list: Message[]) {
  const el = document.getElementById('messages');
  const nearBottom = el ? el.scrollHeight - el.scrollTop - el.clientHeight < 160 : true;
  let added = false;
  for (const m of list) {
    if (!m || m.room_id !== room.id || messages.some((x) => x.id === m.id)) continue;
    messages.push(m);
    added = true;
    if (m.sender_kind === 'ai' && m.sender_id) typing.delete(m.sender_id);
  }
  if (!added) return;
  messages.sort((a, b) => a.id - b.id);
  lastId = messages[messages.length - 1].id;
  if (!el) return;
  if (messages.length === list.length || !el.querySelector('.msg, .note')) renderMessages();
  else {
    for (const m of list) {
      if (!m || el.querySelector(`[data-id="${m.id}"]`) || m.room_id !== room.id) continue;
      el.insertAdjacentHTML('beforeend', messageHtml(m));
    }
  }
  if (nearBottom) el.scrollTop = el.scrollHeight;
  renderTyping();
}

function renderTyping() {
  const el = document.getElementById('typing');
  if (!el) return;
  const names = [...typing.values()];
  el.textContent = names.length ? `${names.join(', ')} ${names.length > 1 ? 'are' : 'is'} typing…` : '';
}

async function openRoom(r: Room) {
  room = r;
  localStorage.setItem(LS.room, r.id);
  document.getElementById('roomName')!.textContent = r.name;
  messages = [];
  lastId = 0;
  typing.clear();
  renderTyping();
  try {
    const res = await api.messages(r.id);
    messages = res.messages;
    lastId = messages.length ? messages[messages.length - 1].id : 0;
  } catch (e) {
    toast((e as Error).message);
  }
  renderMessages();
  subscribe();
  schedulePoll();
}

function subscribe() {
  if (channel) realtime.removeChannel(channel);
  live = false;
  channel = realtime
    .channel(`groupchat:${room.id}`, { config: { broadcast: { self: false } } })
    .on('broadcast', { event: 'message' }, ({ payload }) => addMessages([payload as Message]))
    .on('broadcast', { event: 'typing' }, ({ payload }) => {
      const p = payload as { id: string; name: string; on: boolean };
      if (p.on) typing.set(p.id, p.name);
      else typing.delete(p.id);
      renderTyping();
    })
    .on('broadcast', { event: 'room' }, () => refreshBootstrap())
    .subscribe((status) => {
      live = status === 'SUBSCRIBED';
      schedulePoll();
    });
}

/** Backup in case live updates drop: check for new messages every few seconds. */
function schedulePoll() {
  clearTimeout(pollTimer);
  pollTimer = window.setTimeout(async () => {
    if (document.visibilityState === 'visible') await catchUp();
    schedulePoll();
  }, live ? 15000 : 4000);
}

async function catchUp() {
  try {
    const res = await api.messages(room.id, lastId || undefined);
    addMessages(res.messages);
  } catch {
    /* ignore; next poll retries */
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && api && room) catchUp();
});

async function refreshBootstrap() {
  try {
    data = await api.bootstrap();
    room = data.rooms.find((r) => r.id === room.id) ?? room;
    renderPeople();
  } catch {
    /* ignore */
  }
}

async function stopAis() {
  try {
    await api.stop(room.id, myName);
    typing.clear();
    renderTyping();
    toast('Stopped. The AIs will wait for the next message.');
    catchUp();
  } catch (e) {
    toast((e as Error).message);
  }
}

// ---------------- sheets ----------------
function sheet(title: string, body: string): HTMLElement {
  const wrap = h('div', { class: 'sheet-wrap' }, `<div class="sheet" role="dialog" aria-label="${escapeHtml(title)}"><div class="sheet-head"><h2>${escapeHtml(title)}</h2><button class="icon-btn close" aria-label="Close">✕</button></div><div class="sheet-body">${body}</div></div>`);
  wrap.addEventListener('click', (e) => {
    if (e.target === wrap) wrap.remove();
  });
  wrap.querySelector('.close')!.addEventListener('click', () => wrap.remove());
  document.body.appendChild(wrap);
  return wrap;
}

function showRooms() {
  const s = sheet(
    'Rooms',
    `<div class="list">${data.rooms
      .map((r) => `<button class="row ${r.id === room.id ? 'current' : ''}" data-id="${r.id}">${escapeHtml(r.name)}</button>`)
      .join('')}</div>
     <form class="inline" id="newRoom"><input name="name" placeholder="New room name" maxlength="60" required><button class="primary">Add</button></form>`,
  );
  s.querySelectorAll<HTMLButtonElement>('.row').forEach((b) =>
    b.addEventListener('click', () => {
      const r = data.rooms.find((x) => x.id === b.dataset.id)!;
      s.remove();
      openRoom(r);
    }),
  );
  s.querySelector('#newRoom')!.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = String(new FormData(e.target as HTMLFormElement).get('name') || '').trim();
    try {
      const { room: r } = await api.createRoom(name);
      data.rooms = [...data.rooms.filter((x) => x.id !== r.id), r];
      s.remove();
      openRoom(r);
    } catch (err) {
      toast((err as Error).message);
    }
  });
}

function aiCard(p: PublicParticipant): string {
  const status = p.connected
    ? `<span class="ok">Connected${p.key_source === 'server-secret' ? ' (server secret)' : ''}</span>`
    : '<span class="warn">Not connected yet</span>';
  const custom = p.kind === 'openai_compatible';
  return `<div class="ai-card" data-id="${p.id}">
    <div class="ai-head">${avatar(p.display_name, 'ai', p)}<div><b>${escapeHtml(p.display_name)}</b><br>${status}</div></div>
    <label class="switch"><input type="checkbox" data-f="enabled" ${p.enabled ? 'checked' : ''}> In the room</label>
    <label class="switch"><input type="checkbox" data-f="auto_reply" ${p.auto_reply ? 'checked' : ''}> Auto-reply to every message</label>
    <label>Model<input data-f="model" value="${escapeHtml(p.model)}"></label>
    ${custom ? `<label>Base URL<input data-f="base_url" value="${escapeHtml(p.base_url ?? '')}" inputmode="url"></label>
      <label>API style<select data-f="api_format"><option value="chat" ${p.api_format === 'chat' ? 'selected' : ''}>Chat Completions (most common)</option><option value="responses" ${p.api_format === 'responses' ? 'selected' : ''}>Responses</option></select></label>` : ''}
    <label>API key <small class="muted">(saved on the server, never shown again)</small>
      <div class="inline"><input type="password" data-key autocomplete="off" placeholder="${p.connected ? '•••••••• saved' : 'Paste key here'}"><button class="primary" data-savekey>Save key</button></div></label>
    ${p.key_source === 'saved-in-app' ? '<button class="link" data-clearkey>Remove saved key</button>' : ''}
    ${!['claude', 'chatgpt', 'grok'].includes(p.id) ? '<button class="link danger" data-delete>Remove this AI</button>' : ''}
  </div>`;
}

function showSettings() {
  const hasMuse = data.participants.some((p) => /api\.meta\.ai/.test(p.base_url ?? ''));
  const s = sheet(
    'Settings',
    `<section><h3>Your name</h3><form class="inline" id="nameForm"><input name="name" value="${escapeHtml(myName)}" maxlength="40" required><button class="primary">Save</button></form></section>
     <section><h3>This room: ${escapeHtml(room.name)}</h3>
       <label>Most AI replies in a row <input type="number" id="maxTurns" min="1" max="20" value="${room.max_ai_turns}"></label>
       <label class="switch"><input type="checkbox" id="banter" ${room.ai_banter ? 'checked' : ''}> Let auto-reply AIs answer each other (AI banter)</label>
       <p class="muted small">Either way, an AI answers another AI when it's @mentioned. The limit and the Stop button keep them from going in circles.</p>
     </section>
     <section><h3>AIs</h3><div id="aiList">${data.participants.map(aiCard).join('')}</div>
       <details class="add-ai"><summary>Add another AI (any OpenAI-compatible API)</summary>
         ${hasMuse ? '' : '<button class="secondary" id="musePreset">Fill in Muse (Meta) settings</button>'}
         <form id="addAi">
           <label>Name<input name="display_name" required maxlength="40" placeholder="Muse"></label>
           <label>Base URL<input name="base_url" required placeholder="https://api.example.com/v1" inputmode="url"></label>
           <label>Model<input name="model" required placeholder="model-name"></label>
           <label>API style<select name="api_format"><option value="chat">Chat Completions (most common)</option><option value="responses">Responses</option></select></label>
           <label>Emoji<input name="emoji" maxlength="8" placeholder="🤖"></label>
           <label>API key<input name="api_key" type="password" autocomplete="off" placeholder="Paste key (optional now)"></label>
           <button class="primary">Add AI</button>
         </form>
       </details>
     </section>
     <section><h3>Grok Bot connector</h3>
       <p class="small">Your Grok Bots can join through this connector address. The token is kept off this screen; your Grok Bot has it.</p>
       <code class="copy" id="mcpUrl">${escapeHtml(data.connector.mcp_url)}</code>
       <label>Wake-up webhook <small class="muted">(optional; gets a POST on each new message)</small>
         <div class="inline"><input id="webhook" value="${escapeHtml(data.connector.webhook_url)}" placeholder="https://…" inputmode="url"><button class="primary" id="saveWebhook">Save</button></div></label>
     </section>
     <section><h3>Help us improve</h3><button class="secondary" id="fbBtn">Send feedback</button></section>
     <section><button class="link" id="signOut">Sign out on this device</button><p class="muted small">AI Group Chat ${APP_VERSION}</p></section>`,
  );
  const q = <T extends Element>(sel: string) => s.querySelector(sel) as T;
  q<HTMLFormElement>('#nameForm').addEventListener('submit', (e) => {
    e.preventDefault();
    myName = String(new FormData(e.target as HTMLFormElement).get('name') || '').trim() || myName;
    localStorage.setItem(LS.name, myName);
    toast('Name saved');
    renderMessages();
  });
  q<HTMLInputElement>('#maxTurns').addEventListener('change', async (e) => {
    try {
      room = (await api.updateRoom(room.id, { max_ai_turns: Number((e.target as HTMLInputElement).value) })).room;
      toast('Saved');
    } catch (err) {
      toast((err as Error).message);
    }
  });
  q<HTMLInputElement>('#banter').addEventListener('change', async (e) => {
    try {
      room = (await api.updateRoom(room.id, { ai_banter: (e.target as HTMLInputElement).checked })).room;
      toast('Saved');
    } catch (err) {
      toast((err as Error).message);
    }
  });
  wireAiCards(s);
  q<HTMLButtonElement>('#musePreset')?.addEventListener('click', () => {
    const f = q<HTMLFormElement>('#addAi');
    for (const [k, v] of Object.entries(MUSE_PRESET)) (f.elements.namedItem(k) as HTMLInputElement).value = v;
    (f.elements.namedItem('api_key') as HTMLInputElement).focus();
  });
  q<HTMLFormElement>('#addAi').addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.target as HTMLFormElement).entries());
    try {
      await api.addParticipant(body);
      await refreshBootstrap();
      s.remove();
      showSettings();
      toast('AI added');
    } catch (err) {
      toast((err as Error).message);
    }
  });
  q<HTMLButtonElement>('#saveWebhook').addEventListener('click', async () => {
    try {
      data = await api.saveSettings({ webhook_url: q<HTMLInputElement>('#webhook').value.trim() });
      toast('Webhook saved');
    } catch (err) {
      toast((err as Error).message);
    }
  });
  q<HTMLButtonElement>('#fbBtn').addEventListener('click', () => showFeedback());
  q<HTMLButtonElement>('#signOut').addEventListener('click', () => {
    localStorage.removeItem(LS.code);
    s.remove();
    if (channel) realtime.removeChannel(channel);
    clearTimeout(pollTimer);
    showGate();
  });
}

function wireAiCards(s: HTMLElement) {
  s.querySelectorAll<HTMLElement>('.ai-card').forEach((card) => {
    const id = card.dataset.id!;
    const apply = (parts: PublicParticipant[]) => {
      data.participants = parts;
      renderPeople();
      const fresh = parts.find((p) => p.id === id);
      if (fresh) {
        card.outerHTML = aiCard(fresh);
        wireAiCards(s);
      } else card.remove();
    };
    card.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-f]').forEach((inp) =>
      inp.addEventListener('change', async () => {
        const f = inp.dataset.f!;
        const value = inp instanceof HTMLInputElement && inp.type === 'checkbox' ? inp.checked : inp.value;
        try {
          apply((await api.updateParticipant(id, { [f]: value })).participants);
          toast('Saved');
        } catch (err) {
          toast((err as Error).message);
        }
      }),
    );
    card.querySelector('[data-savekey]')?.addEventListener('click', async (e) => {
      e.preventDefault();
      const k = (card.querySelector('[data-key]') as HTMLInputElement).value.trim();
      if (!k) return toast('Paste the key first');
      try {
        apply((await api.saveKey(id, k)).participants);
        toast('Key saved on the server');
      } catch (err) {
        toast((err as Error).message);
      }
    });
    card.querySelector('[data-clearkey]')?.addEventListener('click', async () => {
      try {
        apply((await api.saveKey(id, '')).participants);
        toast('Key removed');
      } catch (err) {
        toast((err as Error).message);
      }
    });
    card.querySelector('[data-delete]')?.addEventListener('click', async () => {
      if (!confirm('Remove this AI from the chat?')) return;
      try {
        apply((await api.deleteParticipant(id)).participants);
      } catch (err) {
        toast((err as Error).message);
      }
    });
  });
}

function showFeedback(preRating: number | null = null) {
  let rating = preRating;
  const s = sheet(
    'Send feedback',
    `<p class="small">Tell us what's working and what isn't. It goes straight to the developer.</p>
     <div class="stars" role="radiogroup" aria-label="Rating">${[1, 2, 3, 4, 5].map((n) => `<button type="button" data-n="${n}" aria-label="${n} star">★</button>`).join('')}</div>
     <textarea id="fbText" rows="5" maxlength="4000" placeholder="Your thoughts…"></textarea>
     <button class="primary" id="fbSend">Send</button>`,
  );
  const paint = () => s.querySelectorAll<HTMLButtonElement>('.stars button').forEach((b) => b.classList.toggle('lit', rating !== null && Number(b.dataset.n) <= rating));
  paint();
  s.querySelectorAll<HTMLButtonElement>('.stars button').forEach((b) =>
    b.addEventListener('click', () => {
      rating = Number(b.dataset.n);
      paint();
    }),
  );
  s.querySelector('#fbSend')!.addEventListener('click', async () => {
    const message = (s.querySelector('#fbText') as HTMLTextAreaElement).value;
    if (!message.trim() && !rating) return toast('Add a rating or a few words first');
    api.feedback(rating, message, myName).catch(() => undefined);
    review = finish(review);
    saveReview();
    const link = buildFeedbackMailto(FEEDBACK_EMAIL, { rating, message, name: myName, appVersion: APP_VERSION, userAgent: navigator.userAgent });
    s.remove();
    toast('Thank you! Your feedback was saved.');
    if (link) window.location.href = link;
  });
}

function maybeAskForReview() {
  if (!shouldAskForReview(review, Date.now()) || document.querySelector('.review')) return;
  const box = h(
    'div',
    { class: 'review', role: 'dialog', 'aria-label': 'Rate AI Group Chat' },
    `<p><b>Enjoying AI Group Chat?</b><br>If you have a moment, a quick rating would really help. No pressure at all.</p>
     <div class="stars">${[1, 2, 3, 4, 5].map((n) => `<button type="button" data-n="${n}" aria-label="${n} star">★</button>`).join('')}</div>
     <div class="row-btns"><button class="link" data-later>Not now</button><button class="link" data-never>No thanks</button></div>`,
  );
  box.querySelectorAll<HTMLButtonElement>('.stars button').forEach((b) =>
    b.addEventListener('click', () => {
      box.remove();
      showFeedback(Number(b.dataset.n));
    }),
  );
  box.querySelector('[data-later]')!.addEventListener('click', () => {
    review = snooze(review, Date.now());
    saveReview();
    box.remove();
  });
  box.querySelector('[data-never]')!.addEventListener('click', () => {
    review = finish(review);
    saveReview();
    box.remove();
  });
  document.body.appendChild(box);
}

// ---------------- boot ----------------
const urlCode = codeFromUrl();
const storedCode = urlCode || localStorage.getItem(LS.code);
if (storedCode) start(storedCode);
else showGate();
