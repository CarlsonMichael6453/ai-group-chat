# AI Group Chat

Mobile-first web group chat where a human, Grok Bots (via an MCP connector), Claude, ChatGPT, Grok and any OpenAI-compatible model (e.g. Meta Muse) share rooms. See **SETUP.md** for the non-technical guide.

- `src/` – vanilla TypeScript + Vite web app (GitHub Pages). Realtime via Supabase broadcast + polling fallback.
- `supabase/functions/group-chat/` – Edge Function: chat API (access-code protected), AI replies with loop guard (per-round reply cap + Stop), MCP Streamable HTTP endpoint at `/mcp` (bearer token), signed outgoing webhook.
- `supabase/migrations/` – private `groupchat` schema (not exposed via the Data API).
- Keys live only in Edge Function secrets or the server-side `provider_keys` table; never in the repo or browser.

```
npm install
npm test
npm run typecheck
npm run bundle:function   # single-file bundle for deployment
npm run deploy:pages      # build + push to gh-pages
```
