import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

type Tool = "claude" | "codex";
type SessionState = "working" | "idle" | "needs_input";
type JsonObject = Record<string, unknown>;

export type SessionStatus = {
  tool: Tool;
  session_id: string;
  cwd: string;
  repo: string | null;
  branch: string | null;
  state: SessionState;
  updated_at: string;
  last_line: string;
  transcript_path?: string | null;
  // A Codex turn that the user stopped. Its last line is the reply of an earlier turn.
  interrupted?: boolean;
};

const GIT_TIMEOUT_MS = 1000;

const claudeInputNotifications = new Set([
  "permission_prompt",
  "elicitation_dialog",
  "elicitation_url_dialog",
  "agent_needs_input",
  "quota_auto_resume_stale",
]);

export function vstackHome(): string {
  return process.env.VSTACK_HOME || join(homedir(), ".vstack");
}

export function statusDirectory(home = vstackHome()): string {
  return join(home, "status");
}

function asObject(value: unknown): JsonObject | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return;
  return value as JsonObject;
}

function parseObject(value: string): JsonObject | undefined {
  try {
    return asObject(JSON.parse(value));
  } catch {
    return;
  }
}

function eventState(tool: Tool, event: JsonObject): SessionState | undefined {
  switch (event.hook_event_name) {
    case "UserPromptSubmit": return "working";
    case "Stop": return "idle";
    case "Interrupt":
      if (tool === "codex") return "idle";
      break;
    case "PermissionRequest":
      if (tool === "codex") return "needs_input";
      break;
    case "Notification":
      if (tool === "claude" && typeof event.notification_type === "string" &&
        claudeInputNotifications.has(event.notification_type)) return "needs_input";
      break;
  }
}

function gitRead(cwd: string, args: string[], deadline: number): string {
  const timeout = Math.floor(deadline - performance.now());
  if (timeout < 1) return "";
  try {
    return execFileSync("git", ["-C", cwd, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout,
      killSignal: "SIGKILL",
      maxBuffer: 64 * 1024,
    });
  } catch {
    return "";
  }
}

function repositoryName(remote: string): string | null {
  const url = URL.parse(remote);
  const path = url?.hostname ? url.pathname : /^(?:[^@\s:/]+@)?[^/\s:]+:([^?#]+)$/u.exec(remote)?.[1];
  const parts = path?.split("/").filter(Boolean);
  const owner = parts?.at(-2);
  const name = parts?.at(-1)?.replace(/\.git$/u, "");
  if (!owner || !name || /[\s\\\u0000-\u001f\u007f-\u009f]/u.test(owner + name)) return null;
  return `${owner}/${name}`;
}

function repository(cwd: string, deadline: number): string | null {
  const entries = gitRead(cwd, ["config", "--local", "--includes", "--null", "--get-regexp", "^remote\\..+\\.url$"], deadline)
    .split("\0");
  const entry = entries.find((line) => line.startsWith("remote.origin.url\n")) ?? entries[0];
  return repositoryName(entry.slice(entry.indexOf("\n") + 1));
}

// Keep the end of the last two lines, with the line break between them. A question can be there,
// also before a closing line, and a request like "Reply A or B." can follow a heading.
function oneLine(value: unknown): string {
  if (typeof value !== "string") return "";
  const lines = value.split(/[\r\n\u2028\u2029]+/u)
    .map((line) => line.replace(/[\s\u0000-\u001f\u007f-\u009f]+/gu, " ").trim())
    .filter(Boolean);
  return Array.from(lines.slice(-2).join("\n")).slice(-200).join("");
}

function previousStatus(path: string): JsonObject | undefined {
  try {
    return parseObject(readFileSync(path, "utf8"));
  } catch {
    return;
  }
}

function writeStatus(directory: string, path: string, status: SessionStatus): void {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const temporary = join(directory, `.${randomUUID()}.tmp`);
  try {
    writeFileSync(temporary, JSON.stringify(status) + "\n", { flag: "wx", mode: 0o600 });
    renameSync(temporary, path);
  } catch {
    try { unlinkSync(temporary); } catch { /* The temporary file can be absent. */ }
  }
}

function runHook(tool: Tool): void {
  try {
    const event = parseObject(readFileSync(0, "utf8"));
    // `vstack lumi` sets VSTACK_LUMI for Lumi's own session, so Lumi never shows in its own inbox.
    if (!event || process.env.VSTACK_LUMI) return;
    const { session_id, cwd } = event;
    const state = eventState(tool, event);
    if (!state || typeof cwd !== "string" || !cwd ||
      typeof session_id !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/u.test(session_id)) return;

    const updated_at = new Date().toISOString();
    const directory = statusDirectory();
    const path = join(directory, `${tool}-${session_id}.json`);
    const previous = previousStatus(path);
    const transcript = typeof event.transcript_path === "string" && event.transcript_path ?
      event.transcript_path : previous?.transcript_path;
    const last_line = oneLine(event.hook_event_name === "Stop" ? event.last_assistant_message : previous?.last_line);
    const deadline = performance.now() + GIT_TIMEOUT_MS;
    writeStatus(directory, path, {
      tool,
      session_id,
      cwd,
      repo: repository(cwd, deadline),
      branch: gitRead(cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"], deadline).trim() || null,
      state,
      updated_at,
      last_line,
      transcript_path: typeof transcript === "string" ? transcript : null,
      interrupted: event.hook_event_name === "Interrupt",
    });
  } catch {
    // Let the session continue if the hook cannot update its status.
  }
}

if (import.meta.main) {
  const tool = process.argv[2];
  if (tool === "claude" || tool === "codex") runHook(tool);
}
