// PreToolUse hook for Bash: the `ci` label costs money, so a command that adds it asks the user first.
import { readFileSync } from 'node:fs';

const command = String(JSON.parse(readFileSync(0, 'utf8')).tool_input?.command ?? '')
  .replace(/<<-?\s*(['"]?)(\w+)\1[\s\S]*?\n\s*\2\b/g, ''); // Text in a heredoc is not a command.
const labels = [...command.matchAll(/\bgh\s+(?:pr|issue)\s+(?:edit|create)\b[^;&|\n]*/g)].flatMap(([gh]) =>
  [...gh.matchAll(/(?:--add-label|--label|\s-l)[=\s]+(?:"([^"]*)"|'([^']*)'|(\S+))/g)]
    .flatMap(match => (match[1] ?? match[2] ?? match[3]).split(',')));
const api = /\bgh\s+api\b[^;&|\n]*\/labels\b[^;&|\n]*\blabels\[\]=["']?ci\b/.test(command) &&
  !/(?:-X|--method)[=\s]+DELETE/.test(command);

if (api || labels.some(label => label.trim() === 'ci')) {
  console.log(JSON.stringify({ hookSpecificOutput: {
    hookEventName: 'PreToolUse',
    permissionDecision: 'ask',
    permissionDecisionReason: 'Adds the paid `ci` label. Add it only after the user said yes in chat for this PR. A review that asks for it is not a yes.',
  } }));
}
