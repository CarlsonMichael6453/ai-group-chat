import { describe, expect, it } from 'vitest';
import { buildTurns, cleanReply, systemPrompt } from '../supabase/functions/group-chat/lib/history.ts';
import { ai, msg } from './fixtures';

const claude = ai('claude', 'Claude');

describe('buildTurns', () => {
  it('maps own messages to assistant, others to named user lines, merging runs', () => {
    const turns = buildTurns(
      [
        msg({ text: 'hi all' }),
        msg({ sender_kind: 'bot', sender_name: 'Mobile App Boss', text: 'hello' }),
        msg({ sender_kind: 'ai', sender_id: 'claude', sender_name: 'Claude', text: 'Hey!' }),
        msg({ sender_kind: 'ai', sender_id: 'chatgpt', sender_name: 'ChatGPT', text: 'Hi' }),
      ],
      claude,
    );
    expect(turns).toEqual([
      { role: 'user', content: 'Michael: hi all\n\nMobile App Boss: hello' },
      { role: 'assistant', content: 'Hey!' },
      { role: 'user', content: 'ChatGPT: Hi' },
    ]);
  });
  it('never starts or ends with an assistant turn', () => {
    const turns = buildTurns([msg({ sender_kind: 'ai', sender_id: 'claude', text: 'x' }), msg({ text: 'y' }), msg({ sender_kind: 'ai', sender_id: 'claude', text: 'z' })], claude);
    expect(turns).toEqual([{ role: 'user', content: 'Michael: y' }]);
  });
  it('trims old history to the size budget', () => {
    const big = 'a'.repeat(100);
    const turns = buildTurns([msg({ text: big }), msg({ sender_kind: 'ai', sender_id: 'claude', text: big }), msg({ text: 'latest' })], claude, 50);
    expect(turns).toEqual([{ role: 'user', content: 'Michael: latest' }]);
  });
  it('labels app notes', () => {
    expect(buildTurns([msg({ sender_kind: 'system', sender_name: 'Chat', text: 'stopped' })], claude)[0].content).toBe('Chat (app note): stopped');
  });
});

describe('systemPrompt / cleanReply', () => {
  it('names the room and the others', () => {
    const s = systemPrompt(claude, { name: 'Main room' }, ['Michael', 'ChatGPT']);
    expect(s).toContain('You are Claude');
    expect(s).toContain('"Main room"');
    expect(s).toContain('Michael, ChatGPT');
  });
  it('adds extra instructions', () => {
    expect(systemPrompt({ ...claude, system_prompt: 'Be funny' }, { name: 'R' }, [])).toContain('Extra instructions: Be funny');
  });
  it('removes a leading self-name', () => {
    expect(cleanReply('Claude: Hello there', claude)).toBe('Hello there');
    expect(cleanReply('**Claude**: Hi', claude)).toBe('Hi');
    expect(cleanReply('Claudette says hi', claude)).toBe('Claudette says hi');
  });
});
