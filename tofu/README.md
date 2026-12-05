# Tofu

Tofu shows Claude Code and Codex sessions in one inbox. It also shows your open pull requests, check results, and requests for your review. GitHub access is read-only. You decide when to merge.

## Read the inbox

Use Node.js 24.2 or later. To see pull request data, install the GitHub CLI (`gh`) and sign in with `gh auth login`.

Run these commands in any terminal.

```sh
vstack inbox
vstack list
vstack status SESSION_ID
```

- `list` shows session IDs. Replace `SESSION_ID` in the `status` command with an ID from this list.
- Add `--all` to include sessions whose last update is at least seven days old.
- Add `--json` to get JSON output.

The inbox uses these groups.

- **Needs you** shows sessions waiting for permission or input and idle sessions whose last saved line ends with a question mark. It also shows pull requests that need your review and your pull requests that are ready to merge.
- **In progress** shows working sessions and your pull requests with checks pending.
- **New** shows the remaining idle sessions and open pull requests.

Tofu marks a PR ready when CI passes, review requirements are met, all review threads are resolved, and GitHub reports that the PR can merge. If a repo has no checks, an approval takes the place of CI. A repo that requires checks still blocks the merge until they pass. It uses one GitHub GraphQL search per list. If a PR has more than 100 review threads, Tofu reports "Review threads unavailable."

## Control a session

```sh
vstack start claude /path/to/repo "Your task"
vstack start codex /path/to/repo "Your task" --name "Session name"
vstack send SESSION_ID "Your message"
vstack stop RUN_ID
```

- `start` makes a branch from the repo's default branch. It checks out the new branch in a separate folder under `~/.vstack/worktrees` and starts the tool there in the background. The session name comes from the first line of the task, or from `--name`. It prints a run ID. Find the run record (run ID, session ID, name, folder) and log in `~/.vstack/runs`.
- For Claude Code, `start` runs `claude --bg` in auto mode. The session shows by name in the Claude app and in `claude agents`. `claude logs BACKGROUND_ID` prints its output; the run record has the background ID. If Claude Code does not trust the repo, `start` stops and names the folder where you run `claude` once to trust it.
- For Codex, `start` makes a named thread through `codex app-server` and runs one turn in a detached process. The thread shows in the Codex app. Codex runs in the workspace-write sandbox and asks for no approval. The run log has the replies of the turn. The app-server ends after the turn.
- `send` continues a session in its saved folder and prints a run ID. Use the session ID from `list`, not the run ID. For Claude Code, it runs `claude --bg --resume`. If the session is already running, Claude Code starts a copy and says so in the run log. For Codex, it resumes the thread through `codex app-server` and runs one turn, like `start`. If Codex refuses the turn, for example because another run or the Codex app has the thread, `send` prints the reason from Codex.
- `stop` checks the run record. For Claude Code, it runs `claude stop` with the background ID. For Codex, it asks the process that runs the turn to interrupt it and end the app-server. The branch, worktree and log stay in place.

Put `claude` on the terminal's `PATH`. For Codex, Tofu uses `codex` on `PATH`, then the binary in the ChatGPT app. Set `VSTACK_CODEX` to use another binary.

## Install the hooks

Install vstack and choose the Tofu status hooks when prompted. If you skipped them, run this command to add the hooks and the working-style rules.

```sh
vstack setup
```

Setup adds the hooks to `~/.claude/settings.json` and `~/.codex/hooks.json`. It keeps your existing settings and hooks.

1. Open `/hooks` in the Codex CLI or **Settings > Hooks** in the Codex app. Review and trust the new hooks.
2. Open a new session to use the hooks.

The hooks write one JSON file per session to `~/.vstack/status`. To use a different directory, set `VSTACK_HOME` to the same absolute path for the CLI, the watcher, and both tools.

A session appears after its first hook event. At Stop, the hook saves up to 200 characters from the end of the last reply line. The hook also saves the transcript path. The CLI checks when the file last changed. A write after a permission request moves the session to In progress.

Codex reports an interrupt as idle. Claude Code does not send Stop after an interrupt. A Claude session can still show as working. Check the transcript age in `list` or `inbox`.

## Start the Tofu session

Use Node.js 24.2 or later and tmux (`brew install tmux`). Sign in to Claude Code with `/login` (claude.ai subscription). In `/config`, turn on Remote Control for all sessions, so the sessions that Tofu starts show in the Claude app. [Remote Control requirements](https://code.claude.com/docs/en/remote-control#requirements)

Set `TOFU_CHANNELS` and `TOFU_IMESSAGE_TO` in your shell profile before you start Tofu. Both are optional, and the sections below tell what they do.

```sh
export TOFU_CHANNELS="plugin:imessage@claude-plugins-official plugin:discord@claude-plugins-official"
export TOFU_IMESSAGE_TO="you@example.com"
```

Then run `vstack tofu`, or `vstack tofu --always-on` to [keep Tofu running](#keep-tofu-running). Restart Tofu to apply changed settings: run `vstack tofu --always-on` again, or end the `tofu-watcher` and `tofu` tmux sessions with `tmux kill-session -t NAME` and run `vstack tofu`.

`vstack tofu` starts Claude Code with Sonnet in a tmux session named `tofu`, with Remote Control named `tofu` and the Tofu skill. If the session is already running, the command says so. To see Tofu in the terminal, run `tmux attach -t tofu`. Tofu can run `inbox`, `list`, `status`, `start`, `send`, and `stop` without a permission prompt. The skill tells it to start, message, or stop a session only when you ask.

To add iMessage or Discord, install Bun and the official channel plugins. Run `/plugin install imessage@claude-plugins-official` for iMessage or `/plugin install discord@claude-plugins-official` for Discord. Follow Anthropic's steps to configure the Discord bot. For iMessage, sign in with your Apple ID and give your terminal Full Disk Access. Approve the macOS Automation prompt on the first Messages reply. [Claude Code channels setup](https://code.claude.com/docs/en/channels#supported-channels)

List your installed chat channels in `TOFU_CHANNELS`, separated by spaces. The example above adds both. Pair your Discord account after launch. To try iMessage, send a message to yourself from the same Apple ID.

## Get alerts by text

Set `TOFU_IMESSAGE_TO` to your iMessage address (phone number or email) before you start Tofu. Tofu then starts the watcher in a tmux session named `tofu-watcher`. The watcher reads local status and GitHub every 60 seconds without a model. The first check is silent. It sends you one text when **Needs you** changes. The text has session IDs, repos and PR numbers, but no PR titles or session replies. A GitHub read error keeps the last complete PR view for this check. Without `TOFU_IMESSAGE_TO`, the watcher does not run. Approve the macOS Automation prompt on the first alert.

If you text Tofu from your own Apple ID (a chat with yourself), each alert also reaches Tofu as a message from you. The iMessage plugin ignores only the replies that it sent itself, and the watcher is a separate process. Each alert starts with `[Tofu watcher]`, and the Tofu skill tells Tofu to keep it as context and not reply.

## Keep Tofu running

```sh
vstack tofu --always-on
```

This adds the LaunchAgent `~/Library/LaunchAgents/com.github.vraspar.vstack.tofu.plist`. It restarts Tofu now, starts it at each login, and restarts it at 04:00 every day, so each day starts a new conversation. Sessions that Tofu started keep running. The LaunchAgent keeps the `PATH`, `TOFU_CHANNELS`, and `TOFU_IMESSAGE_TO` values of the shell where you ran the command. Run the command again after you change them. Its output goes to `~/.vstack/tofu.log`. `vstack uninstall` removes the LaunchAgent and ends the `tofu` and `tofu-watcher` tmux sessions.

Use the same setup on the Mac mini when you move Tofu. The watcher reads status on the machine that runs it. Laptop status sync is still open.

## Run the tests

```sh
node --test tofu/test/*.test.ts
```

The tests use temporary `HOME` and `VSTACK_HOME` folders, fake `claude`, `codex`, `tmux`, `launchctl`, and `osascript` commands, and simulated GitHub responses.
