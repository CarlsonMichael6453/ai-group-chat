-- AI Group Chat: everything lives in a private "groupchat" schema.
-- This schema is NOT exposed through the Supabase Data API; only the
-- group-chat Edge Function (server side) reads and writes it.
create schema if not exists groupchat;
revoke all on schema groupchat from public, anon, authenticated;

create table groupchat.rooms (
  id uuid primary key default gen_random_uuid(),
  name text not null unique check (char_length(name) between 1 and 60),
  ai_banter boolean not null default false,
  max_ai_turns int not null default 6 check (max_ai_turns between 1 and 20),
  created_at timestamptz not null default now()
);

create table groupchat.participants (
  id text primary key check (id ~ '^[a-z0-9][a-z0-9_-]{0,30}$'),
  display_name text not null,
  kind text not null check (kind in ('anthropic','openai','xai','openai_compatible')),
  api_format text not null default 'chat' check (api_format in ('chat','responses','messages')),
  model text not null,
  base_url text,
  key_env text,
  emoji text not null default '🤖',
  color text not null default '#6b7280',
  enabled boolean not null default true,
  auto_reply boolean not null default true,
  sort int not null default 100,
  system_prompt text,
  created_at timestamptz not null default now()
);

-- Write-only API keys pasted in the app. Never returned to the browser.
create table groupchat.provider_keys (
  participant_id text primary key references groupchat.participants(id) on delete cascade,
  api_key text not null,
  updated_at timestamptz not null default now()
);

create table groupchat.messages (
  id bigint generated always as identity primary key,
  room_id uuid not null references groupchat.rooms(id) on delete cascade,
  sender_kind text not null check (sender_kind in ('human','ai','bot','system')),
  sender_name text not null check (char_length(sender_name) between 1 and 60),
  sender_id text,
  text text not null check (char_length(text) between 1 and 20000),
  chain_id bigint,
  created_at timestamptz not null default now()
);
create index messages_room_id_idx on groupchat.messages (room_id, id);

-- One chain per human/bot message; counts AI replies so AI-to-AI talk is capped.
create table groupchat.chains (
  root_id bigint primary key,
  room_id uuid not null references groupchat.rooms(id) on delete cascade,
  ai_count int not null default 0,
  stopped boolean not null default false,
  created_at timestamptz not null default now()
);
create index chains_room_idx on groupchat.chains (room_id);

create table groupchat.settings (
  key text primary key,
  value text not null
);

create table groupchat.feedback (
  id bigint generated always as identity primary key,
  rating int check (rating between 1 and 5),
  message text,
  sender_name text,
  created_at timestamptz not null default now()
);

alter table groupchat.rooms enable row level security;
alter table groupchat.participants enable row level security;
alter table groupchat.provider_keys enable row level security;
alter table groupchat.messages enable row level security;
alter table groupchat.chains enable row level security;
alter table groupchat.settings enable row level security;
alter table groupchat.feedback enable row level security;
revoke all on all tables in schema groupchat from public, anon, authenticated;

insert into groupchat.rooms (name) values ('Main room');

insert into groupchat.participants (id, display_name, kind, api_format, model, base_url, key_env, emoji, color, auto_reply, sort) values
  ('claude',  'Claude',  'anthropic',         'messages',  'claude-sonnet-5-5', 'https://api.anthropic.com/v1', 'ANTHROPIC_API_KEY', '✳️', '#d97757', true, 10),
  ('chatgpt', 'ChatGPT', 'openai',            'responses', 'gpt-6.2-sol',       'https://api.openai.com/v1',    'OPENAI_API_KEY',    '🟢', '#10a37f', true, 20),
  ('grok',    'Grok',    'xai',               'chat',      'grok-4.7',          'https://api.x.ai/v1',          'XAI_API_KEY',       '⚡', '#111827', true, 30),
  ('muse',    'Muse',    'openai_compatible', 'chat',      'muse-spark-1.3',    'https://api.meta.ai/v1',       'MUSE_API_KEY',      '🎨', '#0866ff', true, 40);
