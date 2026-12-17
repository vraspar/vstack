# vstack

Turn a Mac mini (or any always-on machine) into your personal agent stack for Claude Code and Codex. It runs on the Claude and ChatGPT subscriptions you already pay for, with no API keys. Start, watch, review, and improve your coding agents from the Claude app, iMessage, or Discord.

## Install

Requires Git, Bash, curl, and Node.js 24.2 or later. Install Claude Code and Codex separately.

```bash
curl -fsSL https://raw.githubusercontent.com/vraspar/vstack/main/install.sh | bash
```

To install from a local checkout instead, run `./install.sh`.

The installer clones vstack to `~/.local/share/vstack` (or updates that clone) and puts the `vstack` command in `~/.local/bin`. If `~/.local/bin` is not on your `PATH`, it adds it to your shell startup file; open a new terminal afterward. It also makes the skills available in Claude Code (`/vstack:lumi`, `/vstack:review`, `/vstack:learn`) and in Codex.

In a terminal, the installer asks two yes/no questions, both defaulting to no: add the shared working-style rules, and add the Lumi status hooks. Without a terminal it skips both; run `vstack setup` later to add them. Setup keeps your existing settings and saves a backup under `~/.local/state/vstack/backups` before its first edit to any existing file. Codex asks you to trust new hooks once (`/hooks` in the CLI, or Settings > Hooks in the app).

Start Lumi:

```bash
vstack lumi
```

Lumi runs in a tmux session named `lumi`. To see it, run `tmux attach -t =lumi`. The first time, Claude Code asks whether you trust the vstack folder, and Lumi waits until you answer. Run `tmux attach -t =lumi`, choose **Yes, I trust this folder**, then press Ctrl-b d to leave Lumi running. You need tmux and Claude Code on `PATH` and a Claude account with Remote Control. For PRs to appear in your inbox, sign in to the GitHub CLI (`gh auth login`).

To keep Lumi running, run `vstack lumi --always-on`. Lumi then starts at login and restarts at 04:00 every day with a new conversation.

## How it works

### Lumi, your chief of staff

Lumi keeps one inbox of your Claude Code sessions, your Codex sessions, and your GitHub PRs. It groups them into **Needs you** (sessions waiting for permission or input, PRs that need your review, and your PRs that are ready to merge), **In progress**, and **New**.

On request, Lumi starts a new Claude Code or Codex session on a fresh branch in its own worktree, sends a message to an existing session, or stops a run it started. Each session it starts shows up by name in the Claude app or the Codex app. It never merges, labels, or posts on GitHub; merging stays with you.

The watcher checks the inbox every 60 seconds without using a model. When something new needs you, it wakes Lumi, and Lumi texts you a short brief: which session, what it works on, and what it needs from you. Reply in the chat and Lumi passes your words on, also into a busy Claude Code session, or open the session yourself. A busy Codex thread cannot take a message, so Lumi tells you to open it in the Codex app. When a session that Lumi started finishes a turn, Lumi texts you a short receipt with the result. Lumi also checks your Remote Control sessions on other machines when you ask for the inbox or when the watcher wakes it, and tells you when one waits for you. Each check with new items starts one Lumi turn. Lumi writes one brief per item. Nothing uses a model while nothing changes. If Lumi's Claude Code sign-in ends within two days, or Lumi is signed out, the watcher warns you itself by iMessage if you set `LUMI_IMESSAGE_TO`, also after a sign-out. Without an address, Lumi shows the advance warning in its session while it is still signed in.

### Your existing subscriptions, no API keys

Lumi starts Claude Code sessions with `claude --bg` and Codex threads through `codex app-server`, which use your own Claude Code and Codex sign-ins. A Claude or ChatGPT subscription works with no API key. On an always-on machine like a Mac mini, sign in to Claude Code with `/login` (claude.ai subscription). In `/config`, turn on Remote Control for all sessions, so the sessions that Lumi starts show in the Claude app.

### Talk to Lumi from the Claude app, iMessage, or Discord

By default, you talk to Lumi from the Claude app through Remote Control. You can also connect iMessage and Discord using Anthropic's official channel plugins.

Install the plugins in Claude Code:

```text
/plugin install imessage@claude-plugins-official
/plugin install discord@claude-plugins-official
```

In a terminal, `vstack setup` asks for your own iMessage address and saves it. Lumi then texts its briefs only to you and acts only on your iMessages. Without an address, Lumi sends no iMessage and writes its briefs in its session in the Claude app. To add Discord, set `LUMI_CHANNELS` in your shell profile; `LUMI_CHANNELS` and `LUMI_IMESSAGE_TO` there win over the saved address.

```bash
export LUMI_CHANNELS="plugin:imessage@claude-plugins-official plugin:discord@claude-plugins-official"
export LUMI_IMESSAGE_TO="you@example.com"
```

Then run `vstack lumi` or `vstack lumi --always-on`. Restart Lumi to apply changed settings. See [lumi/README.md](lumi/README.md) for channel setup details and how to restart.

### Review, learning, and shared rules

Alongside Lumi, vstack adds three pieces that both Claude Code and Codex share:

- **Review (`/vstack:review`)**: A strict, evidence-based review of a PR, a local change, or another review (code, PR text, comments, docs, and UX). A fresh Claude reviewer that did not write the change checks it. It sorts findings by impact (blocking, should fix, low-stakes, nit, noise) and reads CI results instead of rerunning CI. It also says how to handle reviews on your own PRs.
- **Learning loop (`/vstack:learn`)**: Finds what you corrected in your sessions and proposes one lasting fix per lesson (a hook or check first, then a rule, then memory). Weekly, it merges duplicates and keeps files small. Nothing changes without your yes.
- **Shared working style (`instructions/working-style.md`)**: One rules file that both tools read in every session: how to write, when to ask, and what to show you. Each repo keeps its own rules; vstack holds only personal rules.

Two extras are for Claude Code only, and the installer does not add or remove them. To use the output style, link `output-styles/text-me.md` into `~/.claude/output-styles` and set `outputStyle` to `Text Me`. To get a prompt before an agent adds the paid `ci` label to a PR, add a `PreToolUse` hook for `Bash` that runs `node /path/to/vstack/hooks/ci-label.ts`.

## Commands

- `vstack lumi` - start Lumi in a tmux session named `lumi`. Add `--always-on` to start it at login and restart it at 04:00 every day.
- `vstack setup` - add the working-style rules and Lumi status hooks.
- `vstack inbox` - show the grouped inbox (`--all` or `--json`). PR data needs `gh auth login`.
- `vstack list` - list sessions (`--all` or `--json`).
- `vstack status SESSION_ID` - show status for one session (`--all` or `--json`). Add `--last N` to also show the session's task and its last N messages.
- `vstack start claude|codex /path/to/repo "task"` - start a new session on a fresh branch in its own worktree. Add `--name "name"` to name the session.
- `vstack send SESSION_ID "message"` - send a message to an existing session.
- `vstack stop RUN_ID` - stop a run Lumi started.
- `vstack update` - fast-forward the vstack checkout. Upgrading from Tofu? Rerun the installer, then run `vstack setup` to move your hooks.
- `vstack uninstall` - remove vstack's links, `PATH` lines, rule blocks, hook entries, and the Lumi LaunchAgent, and end the `lumi` and `lumi-watcher` tmux sessions. Keeps your other settings, backups, and Lumi data, and deletes `~/.local/share/vstack` only when it has no local changes.

## Current limits

- **Restarts once a day**: `vstack lumi --always-on` starts Lumi at login and restarts it at 04:00. If Lumi stops between those times, run `vstack lumi`.
- **Other machines through Remote Control only**: the watcher sees sessions on the machine where it runs, plus GitHub PRs. Lumi sees Remote Control sessions on your other machines only when it checks, and it cannot read their messages. Codex sessions on other machines do not show.
- **Channel requirements**: iMessage needs Full Disk Access for the terminal and passes only text and images. Discord needs your own bot.

## Docs

- [skills/lumi/SKILL.md](skills/lumi/SKILL.md) - Lumi skill
- [skills/review/SKILL.md](skills/review/SKILL.md) - review skill
- [skills/learn/SKILL.md](skills/learn/SKILL.md) - session learning skill
- [instructions/working-style.md](instructions/working-style.md) - shared personal rules for Claude Code and Codex
- [lumi/README.md](lumi/README.md) - Lumi and channel setup
- [docs/PLAN.md](docs/PLAN.md) - principles and open questions
