import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { loadInbox } from '../cli/vstack.ts';
import { watchNeedsYou } from './watcher.ts';

const server = new Server({ name: 'tofu-watcher', version: '0.1.0' }, {
  capabilities: { experimental: { 'claude/channel': {} } },
  instructions: 'A Tofu watcher alert means the Needs you group changed. Read the inbox and report it. Wait for a user request before you act.',
});
const changed = watchNeedsYou();
let timer: ReturnType<typeof setInterval> | undefined;
let reading = false;
let closed = false;

async function poll(): Promise<void> {
  if (reading || closed) return;
  reading = true;
  try {
    const inbox = await loadInbox();
    if (!closed && changed(inbox)) {
      await server.notification({
        method: 'notifications/claude/channel',
        params: { content: 'The Needs you group changed. Read the Tofu inbox.' },
      });
    }
  } catch {
    if (!closed) console.error('The Tofu watcher could not check the inbox.');
  } finally {
    reading = false;
  }
}

server.oninitialized = () => {
  void poll();
  timer = setInterval(poll, 60_000);
};
server.onclose = () => {
  closed = true;
  clearInterval(timer);
};
process.stdin.once('end', () => { void server.close(); });
await server.connect(new StdioServerTransport());
