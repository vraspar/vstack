import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const hook = fileURLToPath(new URL('ci-label.ts', import.meta.url));
const asks = (command: string) => {
  const result = spawnSync(process.execPath, [hook], { input: JSON.stringify({ tool_input: { command } }), encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout !== '' && JSON.parse(result.stdout).hookSpecificOutput.permissionDecision === 'ask';
};

test('asks before a command adds the ci label', () => {
  for (const command of [
    'gh pr edit 1 --repo o/r --add-label ci >/dev/null && gh pr view 1',
    'gh pr comment 1 --body-file c.md && gh pr edit 1 -R o/r --add-label ci',
    'gh pr create --title x --label "priority: high,ci"',
    'gh api repos/o/r/issues/1/labels -f "labels[]=ci"',
  ]) assert.equal(asks(command), true, command);
});

test('lets other commands through', () => {
  for (const command of [
    'gh pr edit 1 --add-label "priority: high"',
    'gh pr edit 1 --remove-label ci',
    "cat > note.md <<'EOF'\ngh pr edit 1 --add-label ci\nEOF",
    'git push',
  ]) assert.equal(asks(command), false, command);
});
