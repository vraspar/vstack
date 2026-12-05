import { readFileSync } from 'node:fs';
import type { SessionStatus } from '../hooks/status.ts';

export type Message = { role: 'user' | 'assistant'; text: string };
export type Transcript = { task: string | null; messages: Message[] };
type Entry = Record<string, any>;

const reminder = /<system-reminder>[\s\S]*?<\/system-reminder>/g;
const textOf = (parts: unknown[]) => parts.filter((part): part is string => typeof part === 'string').join('\n').trim();

// Claude Code writes one line per content block. Keep the text that the user typed and the text of
// the replies. Leave out tool calls and results, thinking, and lines that Claude Code adds itself:
// meta lines, subagent lines, summaries after compaction, task notifications, system reminders, and
// the output of a local command such as /model.
function claudeMessage(entry: Entry): Message | undefined {
  const role = entry.type;
  if ((role !== 'user' && role !== 'assistant') || entry.isMeta || entry.isSidechain || entry.isCompactSummary) return;
  if (role === 'user' && entry.origin && entry.origin.kind !== 'human') return;
  const content = entry.message?.content;
  const parts = typeof content === 'string' ? [content] : Array.isArray(content) ?
    content.map(block => block?.type === 'text' ? block.text : undefined) : [];
  // A system reminder can share a block with the text that the user typed.
  const text = textOf(parts.map(part => typeof part === 'string' ? part.replace(reminder, '') : part));
  return text && !text.startsWith('<local-command-stdout>') ? { role, text } : undefined;
}

// A Codex rollout records each finished user and agent message as an item_completed event.
function codexMessage(entry: Entry): Message | undefined {
  const item = entry.type === 'event_msg' && entry.payload?.type === 'item_completed' ? entry.payload.item : undefined;
  const role = item?.type === 'UserMessage' ? 'user' : item?.type === 'AgentMessage' ? 'assistant' : undefined;
  if (!role || !Array.isArray(item.content)) return;
  const text = textOf(item.content.map((part: Entry) => part?.text));
  return text ? { role, text } : undefined;
}

// Keeps the start and the end of a long message on one line. A question can be at the end.
function excerpt(text: string): string {
  const characters = Array.from(text.replace(/[\s\u0000-\u001f\u007f-\u009f]+/gu, ' ').trim());
  if (characters.length <= 500) return characters.join('');
  return `${characters.slice(0, 250).join('')} … ${characters.slice(-250).join('')}`;
}

// The first user message is the task. The last messages come after it. Returns undefined when the
// transcript cannot be read.
export function readTranscript(session: SessionStatus, last: number): Transcript | undefined {
  let content: string;
  try {
    if (!session.transcript_path) return;
    content = readFileSync(session.transcript_path, 'utf8');
  } catch {
    return;
  }
  const read = session.tool === 'claude' ? claudeMessage : codexMessage;
  const messages = content.split('\n').flatMap(line => {
    try {
      const message = line && read(JSON.parse(line));
      return message ? [{ role: message.role, text: excerpt(message.text) }] : [];
    } catch {
      return [];
    }
  });
  const task = messages.findIndex(message => message.role === 'user');
  return { task: messages[task]?.text ?? null, messages: messages.slice(task + 1).slice(-last) };
}
