# vstack

Turn a Mac mini (or any always-on machine) into your personal agent stack for Claude Code and Codex. It runs on the Claude and ChatGPT subscriptions you already pay for, with no API keys. Start, watch, review, and improve your coding agents from the Claude app, iMessage, or Discord.

## Install

Requires Git, Bash, curl, and Node.js 24.2 or later. Install Claude Code and Codex separately.

```bash
curl -fsSL https://raw.githubusercontent.com/vraspar/vstack/main/install.sh | bash
```

To install from a local checkout instead, run `./install.sh`.

The installer clones vstack to `~/.local/share/vstack` (or updates that clone) and puts the `vstack` command in `~/.local/bin`. If `~/.local/bin` is not on your `PATH`, it adds it to your shell startup file; open a new terminal afterward. It also makes the skills available in Claude Code (`/vstack:tofu`, `/vstack:review`, `/vstack:learn`) and in Codex.

In a terminal, the installer asks two yes/no questions, both defaulting to no: add the shared working-style rules, and add the Tofu status hooks. Without a terminal it skips both; run `vstack setup` later to add them. Setup keeps your existing settings and saves a backup under `~/.local/state/vstack/backups` before its first edit to any existing file. Codex asks you to trust new hooks once (`/hooks` in the CLI, or Settings > Hooks in the app).

Start Tofu:

```bash
vstack tofu
```

Tofu runs in a tmux session named `tofu`. To see it, run `tmux attach -t tofu`. You need tmux and Claude Code on `PATH` and a Claude account with Remote Control. For PRs to appear in your inbox, sign in to the GitHub CLI (`gh auth login`).

To keep Tofu running, run `vstack tofu --always-on`. Tofu then starts at login and restarts at 04:00 every day with a new conversation.

## How it works

### Tofu, your chief of staff

Tofu keeps one inbox of your Claude Code sessions, your Codex sessions, and your GitHub PRs. It groups them into **Needs you** (sessions waiting for permission or input, PRs that need your review, and your PRs that are ready to merge), **In progress**, and **New**.

On request, Tofu starts a new Claude Code or Codex session on a fresh branch in its own worktree, sends a message to an existing session, or stops a run it started. Each session it starts shows up by name in the Claude app or the Codex app. It never merges, labels, or posts on GitHub; merging stays with you.

The watcher checks the inbox every 60 seconds without using a model and texts you on iMessage when something new needs you. In an iMessage chat with yourself, each alert also starts one Tofu turn.

### Your existing subscriptions, no API keys

Tofu starts Claude Code sessions with `claude --bg` and Codex threads through `codex app-server`, which use your own Claude Code and Codex sign-ins. A Claude or ChatGPT subscription works with no API key. On an always-on machine like a Mac mini, sign in to Claude Code with `/login` (claude.ai subscription). In `/config`, turn on Remote Control for all sessions, so the sessions that Tofu starts show in the Claude app.

### Talk to Tofu from the Claude app, iMessage, or Discord

By default, you talk to Tofu from the Claude app through Remote Control. You can also connect iMessage and Discord using Anthropic's official channel plugins.

Install the plugins in Claude Code:

```text
/plugin install imessage@claude-plugins-official
/plugin install discord@claude-plugins-official
```

Set `TOFU_CHANNELS` and `TOFU_IMESSAGE_TO` in your shell profile before you start Tofu. `TOFU_IMESSAGE_TO` is your iMessage address for watcher alerts.

```bash
export TOFU_CHANNELS="plugin:imessage@claude-plugins-official plugin:discord@claude-plugins-official"
export TOFU_IMESSAGE_TO="you@example.com"
```

Then run `vstack tofu` or `vstack tofu --always-on`. Restart Tofu to apply changed settings. See [tofu/README.md](tofu/README.md) for channel setup details and how to restart.

### Cross-model review, learning, and shared rules

Alongside Tofu, vstack adds three pieces that both Claude Code and Codex share:

- **Cross-model review (`/vstack:review`)**: A strict, evidence-based review of a PR, a local change, or another review (code, PR text, comments, docs, and UX). The other model reviews each change: Codex reviews Claude's work, and Claude reviews Codex's. It sorts findings by impact (blocking, should fix, low-stakes, nit, noise) and reads CI results instead of rerunning CI.
- **Learning loop (`/vstack:learn`)**: Finds what you corrected in your sessions and proposes one lasting fix per lesson (a hook or check first, then a rule, then memory). Weekly, it merges duplicates and keeps files small. Nothing changes without your yes.
- **Shared working style (`instructions/working-style.md`)**: One rules file that both tools read in every session: how to write, when to ask, and what to show you. Each repo keeps its own rules; vstack holds only personal rules.

## Commands

- `vstack tofu` - start Tofu in a tmux session named `tofu`. Add `--always-on` to start it at login and restart it at 04:00 every day.
- `vstack setup` - add the working-style rules and Tofu status hooks.
- `vstack inbox` - show the grouped inbox (`--all` or `--json`). PR data needs `gh auth login`.
- `vstack list` - list sessions (`--all` or `--json`).
- `vstack status SESSION_ID` - show status for one session (`--all` or `--json`).
- `vstack start claude|codex /path/to/repo "task"` - start a new session on a fresh branch in its own worktree. Add `--name "name"` to name the session.
- `vstack send SESSION_ID "message"` - send a message to an existing session.
- `vstack stop RUN_ID` - stop a run Tofu started.
- `vstack update` - fast-forward the vstack checkout.
- `vstack uninstall` - remove vstack's links, `PATH` lines, rule blocks, hook entries, and the Tofu LaunchAgent, and end the `tofu` and `tofu-watcher` tmux sessions. Keeps your other settings, backups, and Tofu data, and deletes `~/.local/share/vstack` only when it has no local changes.

## Current limits

- **Restarts once a day**: `vstack tofu --always-on` starts Tofu at login and restarts it at 04:00. If Tofu stops between those times, run `vstack tofu`.
- **One machine for now**: Tofu sees sessions on the machine where it runs, plus GitHub PRs. Sessions on another machine (your laptop) do not show up yet.
- **Channel requirements**: iMessage needs Full Disk Access for the terminal and passes only text and images. Discord needs your own bot.
- **Alerts in a chat with yourself**: If you text Tofu from your own Apple ID, each watcher alert also reaches Tofu as a message from you. Tofu keeps it as context and does not reply.

## Docs

- [skills/tofu/SKILL.md](skills/tofu/SKILL.md) - Tofu skill
- [skills/review/SKILL.md](skills/review/SKILL.md) - cross-model review skill
- [skills/learn/SKILL.md](skills/learn/SKILL.md) - session learning skill
- [instructions/working-style.md](instructions/working-style.md) - shared personal rules for Claude Code and Codex
- [tofu/README.md](tofu/README.md) - Tofu and channel setup
- [docs/PLAN.md](docs/PLAN.md) - principles and open questions
