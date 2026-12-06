// Type-checks the Edge Function with Deno if it is installed; otherwise explains how to.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
const candidates = [process.env.DENO_BIN, `${homedir()}/.deno/bin/deno`, 'deno'].filter(Boolean);
const deno = candidates.find((c) => c === 'deno' || existsSync(c));
const r = spawnSync(deno, ['check', '--config', 'supabase/functions/group-chat/deno.json', 'supabase/functions/group-chat/index.ts'], { stdio: 'inherit' });
if (r.error) {
  console.warn('Deno not found: skipped Edge Function type check. Install from https://deno.land to run it.');
  process.exit(0);
}
process.exit(r.status ?? 1);
