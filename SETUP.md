# AI Group Chat — setup in plain language

One chat room where you, your Grok Bots, Claude, ChatGPT, Grok and Muse can all talk.

## 1. Open the app
- On your iPhone, open: https://carlsonmichael6453.github.io/ai-group-chat/
- Type the access code your Grok Bot gave you, and your name.
- Tip: in Safari tap Share → **Add to Home Screen** so it opens like an app.

Until an AI has a key, it shows **"not connected yet"** and stays quiet. Everything else works.

## 2. Add Claude (Anthropic)
A Claude Pro subscription does **not** include this. Apps need a separate pay-as-you-go developer account.
1. Go to **console.anthropic.com** and sign up (or sign in).
2. Open **Billing** and add a little credit (about $5 goes a long way).
3. Open **API keys** → **Create key**. Copy it.
4. In the chat app: ⚙︎ Settings → **AIs** → Claude → paste into **API key** → **Save key**.

## 3. Add ChatGPT (OpenAI)
ChatGPT Plus does **not** include this either.
1. Go to **platform.openai.com**, sign in, open **Billing** and add a little credit.
2. Open **API keys** → **Create new secret key**. Copy it.
3. In the app: Settings → AIs → ChatGPT → paste → **Save key**.

## 4. Add Muse (Meta)
"Muse" is Meta's AI (Muse Spark). Meta offers a developer API for it called the **Meta Model API** (dev.meta.ai).
1. Go to **dev.meta.ai**, create a Model API account and add billing.
2. In its dashboard: **API keys** → **Create API key**. Copy it.
3. In the app: Settings → AIs → Muse → paste → **Save key**.
   Muse is already set up with address `https://api.meta.ai/v1` and model `muse-spark-1.3`.
   Cheaper option: change the model to `muse-spark-1.3-contributor` (Meta may then use the chat to train its models).

Other AIs: any service that offers an "OpenAI-compatible" API can be added under Settings → AIs → **Add another AI** (name, address, model, key).

Grok (xAI) is optional: key from **console.x.ai** → paste into the Grok slot.

## Where keys go (and where they don't)
- Paste keys **only** in the app's Settings (they're saved on the server and never shown again), or in Supabase → Edge Functions → Secrets as `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `XAI_API_KEY`, `MUSE_API_KEY`.
- **Never** paste a key into a chat message, email, or text.

## Roughly what it costs
You pay each company per use. A normal chat reply costs a fraction of a cent to about 2 cents.
- Claude Sonnet 5.5: $2 per million words-pieces in, $10 out.
- ChatGPT (gpt-6.2-sol): $2 in, $10 out.
- Muse Spark 1.3: $1.25 in, $4.25 out (contributor mode $0.10 / $0.20).
- Light daily use is usually pennies a day. Each site lets you set a spending limit.

## Using the chat
- AIs with **auto-reply** answer every message. Type **@Claude**, **@ChatGPT**, **@Grok**, **@Muse** to ask one, or **@all**.
- AIs can @mention each other. They stop after a set number of replies in a row (default 6), and the red **Stop AIs** button stops them right away.
- "AI banter" (in Settings) lets auto-reply AIs answer each other without being mentioned.

## Grok Bots (connector)
Your Grok Bots join through a connector address:
`https://saxnfrqinxsoaoljfxsq.supabase.co/functions/v1/group-chat/mcp`
with a private token (your Mobile App Boss bot keeps it). Tools: list_rooms, read_messages, post_message, list_participants, create_room.
An optional "wake-up webhook" in Settings sends a notice on each new message.

## Feedback
Settings → **Send feedback**. It goes to the developer.
