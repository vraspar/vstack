import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { statusDirectory, type SessionStatus } from "../hooks/status.ts";

const hook = fileURLToPath(new URL("../hooks/status.ts", import.meta.url));

function fixture(t: TestContext) {
  const root = mkdtempSync(fileURLToPath(new URL(".status-test-", import.meta.url)));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const home = join(root, "vstack");
  const cwd = join(root, "project");
  const transcript = join(root, "transcript.jsonl");
  mkdirSync(cwd);

  function run(tool: SessionStatus["tool"], input: string | object, settings: NodeJS.ProcessEnv = {}): void {
    const env = { ...process.env, VSTACK_HOME: home, GIT_CEILING_DIRECTORIES: root, ...settings };
    if (!settings.VSTACK_LUMI) delete env.VSTACK_LUMI;
    const result = spawnSync(process.execPath, [hook, tool], {
      input: typeof input === "string" ? input : JSON.stringify(input),
      encoding: "utf8",
      env,
      timeout: 3000,
    });
    assert.equal(result.error, undefined);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
  }

  function read(tool: SessionStatus["tool"], sessionId: string): SessionStatus {
    return JSON.parse(readFileSync(join(statusDirectory(home), `${tool}-${sessionId}.json`), "utf8"));
  }

  return { root, home, cwd, transcript, run, read };
}

test("Claude writes one status file through a turn and ignores informational notifications", (t) => {
  const { home, cwd, transcript, run, read } = fixture(t);
  execFileSync("git", ["-C", cwd, "init", "--quiet", "--initial-branch", "feature/status"]);
  execFileSync("git", ["-C", cwd, "remote", "add", "upstream", "git@example.invalid:Other/project.git"]);
  execFileSync("git", ["-C", cwd, "remote", "add", "origin", "https://user:secret@example.invalid/Example/project.git"]);

  const nestedCwd = join(cwd, "nested");
  mkdirSync(nestedCwd);
  const input = { session_id: "claude-fixture", cwd: nestedCwd, transcript_path: transcript };
  run("claude", { ...input, hook_event_name: "UserPromptSubmit", prompt: "Private prompt" });
  const status = read("claude", input.session_id);
  assert.deepEqual(status, {
    tool: "claude",
    session_id: input.session_id,
    cwd: nestedCwd,
    repo: "Example/project",
    branch: "feature/status",
    state: "working",
    updated_at: status.updated_at,
    last_line: "",
    transcript_path: transcript,
    interrupted: false,
  });
  assert.equal(new Date(status.updated_at).toISOString(), status.updated_at);

  run("claude", { ...input, hook_event_name: "Notification", notification_type: "permission_prompt" });
  assert.equal(read("claude", input.session_id).state, "needs_input");

  run("claude", {
    ...input, hook_event_name: "Stop", last_assistant_message: "Reply\n" + "🙂".repeat(210),
  });
  const stopped = read("claude", input.session_id);
  assert.equal(stopped.state, "idle");
  assert.equal(stopped.last_line, "🙂".repeat(200));
  run("claude", { ...input, hook_event_name: "Notification", notification_type: "idle_prompt" });
  assert.deepEqual(read("claude", input.session_id), stopped);
  // A question before a closing line stays in the saved text.
  run("claude", { ...input, hook_event_name: "Stop", last_assistant_message: "Done.\n\nDo you want a PR?\nI can open one today." });
  assert.equal(read("claude", input.session_id).last_line, "Do you want a PR?\nI can open one today.");

  const directory = statusDirectory(home);
  const file = `claude-${input.session_id}.json`;
  assert.deepEqual(readdirSync(directory), [file]);
  assert.equal(statSync(directory).mode & 0o077, 0);
  assert.equal(statSync(join(directory, file)).mode & 0o077, 0);
});

test("Codex keeps the Stop reply and goes idle on Interrupt", (t) => {
  const { cwd, transcript, run, read } = fixture(t);
  const input = { session_id: "codex-fixture", cwd };
  run("codex", { ...input, transcript_path: transcript, hook_event_name: "PermissionRequest" });
  const waiting = read("codex", input.session_id);
  assert.equal(waiting.state, "needs_input");
  assert.equal(waiting.repo, null);
  assert.equal(waiting.branch, null);
  assert.equal(waiting.last_line, "");
  assert.equal(waiting.transcript_path, transcript);

  const question = "Done.\n\n" + "word ".repeat(60) + "Open the PR?";
  run("codex", { ...input, transcript_path: transcript, hook_event_name: "Stop", last_assistant_message: question });
  const stopped = read("codex", input.session_id);
  assert.equal(stopped.state, "idle");
  assert.equal(stopped.last_line, ("word ".repeat(60) + "Open the PR?").slice(-200));

  run("codex", { ...input, transcript_path: null, hook_event_name: "UserPromptSubmit" });
  const working = read("codex", input.session_id);
  assert.equal(working.state, "working");
  assert.equal(working.last_line, stopped.last_line);
  assert.equal(working.transcript_path, transcript);

  run("codex", { ...input, hook_event_name: "Interrupt", last_assistant_message: "New reply" });
  const interrupted = read("codex", input.session_id);
  assert.equal(interrupted.state, "idle");
  assert.equal(interrupted.last_line, stopped.last_line);
  // The old question is not a new one, so the inbox can tell.
  assert.equal(interrupted.interrupted, true);
  assert.equal(stopped.interrupted, false);
});

test("the hook exits quietly on invalid input and status write failures", (t) => {
  const { root, home, cwd, run } = fixture(t);
  run("claude", "{invalid JSON");
  run("codex", { session_id: "a/../../escape", cwd, hook_event_name: "Stop" });
  run("codex", { session_id: "unsupported", cwd, hook_event_name: "Notification" });
  assert.deepEqual(readdirSync(root), ["project"]);

  writeFileSync(home, "status directory is not writable here");
  run("claude", { session_id: "blocked", cwd, hook_event_name: "Stop" });
  assert.equal(readFileSync(home, "utf8"), "status directory is not writable here");
});

test("the hook writes nothing in Lumi's own session", (t) => {
  const { root, cwd, run } = fixture(t);
  for (const tool of ["claude", "codex"] as const) {
    for (const hook_event_name of ["UserPromptSubmit", "Stop"]) {
      run(tool, { session_id: "lumi-session", cwd, hook_event_name, last_assistant_message: "Which session?" }, { VSTACK_LUMI: "1" });
    }
  }
  assert.deepEqual(readdirSync(root), ["project"]);
});
