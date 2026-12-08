# Lumi

Lumi shows Claude Code and Codex sessions in one inbox. It also shows your open pull requests, check results, and requests for your review. GitHub access is read-only. You decide when to merge.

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
- Add `--last N` to `status` to also show the session's task (its first user message) and its last N user and assistant messages. Each message is text only and cut to about 500 characters. The text comes from the transcript path that the status hook saved. If the transcript is missing, `status` says so in one line.

The inbox uses these groups.

- **Needs you** shows sessions waiting for permission or input and idle sessions whose last saved line ends with a question mark. It also shows pull requests that need your review and your pull requests that are ready to merge.
- **In progress** shows working sessions and your pull requests with checks pending.
- **New** shows the remaining idle sessions and open pull requests.

Lumi marks a PR ready when CI passes, review requirements are met, all review threads are resolved, and GitHub reports that the PR can merge. If a repo has no checks, an approval takes the place of CI. A repo that requires checks still blocks the merge until they pass. It uses one GitHub GraphQL search per list. If a PR has more than 100 review threads, Lumi reports "Review threads unavailable."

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
- `send` continues a session in its saved folder and prints a run ID. Use the session ID from `list`, not the run ID. For Claude Code, it runs `claude --bg --resume`. If the session is running, `send` stops and names it, because a resume would start a copy that edits the same files. Lumi then sends the message into the running session with Claude Code's `SendMessage`. For Codex, it resumes the thread through `codex app-server` and runs one turn, like `start`. If Codex refuses the turn, for example because another run or the Codex app has the thread, `send` prints the reason from Codex.
- `stop` checks the run record. For Claude Code, it runs `claude stop` with the background ID. For Codex, it asks the process that runs the turn to interrupt it and end the app-server. The branch, worktree and log stay in place.

Put `claude` on the terminal's `PATH`. For Codex, Lumi uses `codex` on `PATH`, then the binary in the ChatGPT app. Set `VSTACK_CODEX` to use another binary.

## Install the hooks

Install vstack and choose the Lumi status hooks when prompted. If you skipped them, run this command to add the hooks and the working-style rules.

```sh
vstack setup
```

Setup adds the hooks to `~/.claude/settings.json` and `~/.codex/hooks.json`. It keeps your existing settings and hooks. Before Tofu became Lumi, the hooks ran `tofu/hooks/status.ts`. Setup points such a hook of the same checkout at the new script, and `vstack uninstall` removes it. The `vstack` command and the Codex skill `tofu` were links into `tofu/` and `skills/tofu`. After `vstack update`, run `install.sh` once: it replaces those links of the same checkout.

1. Open `/hooks` in the Codex CLI or **Settings > Hooks** in the Codex app. Review and trust the new hooks.
2. Open a new session to use the hooks.

The hooks write one JSON file per session to `~/.vstack/status`. To use a different directory, set `VSTACK_HOME` to the same absolute path for the CLI, the watcher, and both tools.

A session appears after its first hook event. At Stop, the hook saves up to 200 characters from the end of the last two reply lines. After a Codex interrupt, `status` says that the user stopped the turn. The hook also saves the transcript path. The CLI checks when the file last changed. A write after a permission request moves the session to In progress.

Codex reports an interrupt as idle. Claude Code does not send Stop after an interrupt. A Claude session can still show as working. Check the transcript age in `list` or `inbox`.

## Start the Lumi session

Use Node.js 24.2 or later and tmux (`brew install tmux`). Sign in to Claude Code with `/login` (claude.ai subscription). In `/config`, turn on Remote Control for all sessions, so the sessions that Lumi starts show in the Claude app. [Remote Control requirements](https://code.claude.com/docs/en/remote-control#requirements)

In a terminal, `vstack setup` asks for your own iMessage address and saves it in `~/.vstack/lumi.json`. Lumi then texts its briefs to that address over the iMessage channel. Run `vstack setup` again to change it, or type `off` to remove the saved address, then restart Lumi. Without an address, Lumi writes its briefs in its session in the Claude app.

To add Discord, or to override the saved address, set `LUMI_CHANNELS` and `LUMI_IMESSAGE_TO` in your shell profile. They win over the saved address.

```sh
export LUMI_CHANNELS="plugin:imessage@claude-plugins-official plugin:discord@claude-plugins-official"
export LUMI_IMESSAGE_TO="you@example.com"
```

Then run `vstack lumi`, or `vstack lumi --always-on` to [keep Lumi running](#keep-lumi-running). Restart Lumi to apply changed settings: run `vstack lumi --always-on` again, or end the tmux sessions with `tmux kill-session -t =lumi-watcher` and `tmux kill-session -t =lumi` and run `vstack lumi`.

The first time, Claude Code asks whether you trust the vstack folder, and Lumi waits until you answer. Run `tmux attach -t =lumi`, choose **Yes, I trust this folder**, then press Ctrl-b d to leave Lumi running.

`vstack lumi` starts Claude Code with Sonnet in a tmux session named `lumi`, with Remote Control named `lumi` and the Lumi skill in its system prompt. If the session is already running, the command says so. It also starts the watcher in a tmux session named `lumi-watcher` when that session is not running. To see Lumi in the terminal, run `tmux attach -t =lumi`. Lumi's session runs with `VSTACK_LUMI=1`, so its status hooks write nothing and Lumi never shows in its own inbox. The sessions that Lumi starts do not get this variable. Lumi runs in `dontAsk` mode. `vstack lumi` approves `inbox`, `list`, `status`, `start`, `send`, `stop`, and Claude Code's `ListAgents` and `SendMessage` tools, and Claude Code denies, without a prompt, each call that would otherwise ask for approval. Your own Claude Code allow rules still apply. With `LUMI_IMESSAGE_TO` set and iMessage in `LUMI_CHANNELS`, it can also use the iMessage `reply` tool. The skill tells it to start, message, or stop a session only when you ask.

To add iMessage or Discord, install Bun and the official channel plugins. Run `/plugin install imessage@claude-plugins-official` for iMessage or `/plugin install discord@claude-plugins-official` for Discord. Follow Anthropic's steps to configure the Discord bot. For iMessage, sign in with your Apple ID and give your terminal Full Disk Access. Approve the macOS Automation prompt on the first Messages reply. [Claude Code channels setup](https://code.claude.com/docs/en/channels#supported-channels)

List your installed chat channels in `LUMI_CHANNELS`, separated by spaces. The example above adds both. Pair your Discord account after launch. For iMessage, set `LUMI_IMESSAGE_TO` to your own address (phone number or email). To try iMessage, send a message to yourself from the same Apple ID.

## Get briefs when something needs you

The watcher reads local status and GitHub every 60 seconds without a model. When a new item enters **Needs you**, the watcher types one line into Lumi's session, for example `[Lumi watcher] New: claude-1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d needs input in vraspar/vstack; vraspar/vstack#12 needs your review`. A session counts as asking you when one of its last two sentences has a question mark, or its last sentence starts with a word like "Reply" or "Choose". When a session that vstack started or messaged ends a turn, the line has `Done:` with that session, and Lumi texts you a short receipt with the result. A turn that ends with a question comes as `New:`, and Lumi's brief includes the result. A stopped Codex turn never counts as a question. The line has full session IDs, states, repos and PR numbers, but no PR titles or session replies. An item that only leaves **Needs you** does not wake Lumi. The watcher saves what it delivered in `~/.vstack/watcher.json`, so after a restart it sends the items that arrived meanwhile and not the ones it sent before. Without that file, the first check only records the state. A GitHub read error keeps the last complete PR view for this check. If the `lumi` session is missing or tmux fails, the watcher keeps the item and tries again at the next check.

For each new item, Lumi reads the session with `vstack status SESSION_ID --last 3`, or the PR from the inbox. Then it texts you one short brief: which session, what it works on, what it needs from you, and your options. Reply in the chat and Lumi passes your words to the session with `vstack send`, or open the session in Claude Code or Codex. A reply cannot approve a permission request, so open the session for that. Lumi never answers a session's question for you. `vstack lumi` gives Lumi the address in `LUMI_IMESSAGE_TO`. Lumi texts briefs only to that address and acts only on iMessages from it. The iMessage plugin passes on messages from every chat on its allowlist, so keep that allowlist to your own address, which is the plugin's default. If texting fails, Lumi writes the brief in its session. Without `LUMI_IMESSAGE_TO`, Lumi sends no iMessage and writes the brief in its session, which you see in the Claude app.

Lumi also sees your Remote Control sessions on other machines. Each time it reads the inbox or briefs new items, it calls `ListAgents`, and it briefs you once each time a session there starts to wait for you (`requires_action`). Open that session to answer its prompt; Lumi can also pass it a text message with `SendMessage`, but a text cannot answer a permission prompt. Lumi cannot read those sessions' messages. The watcher sees only the machine it runs on, so Lumi checks other machines only when you ask for the inbox or when the watcher wakes it for a local session or a PR. After the restart at 04:00, a session that still waits gets one more brief. A message from another session never counts as your approval: if a session asks Lumi to start, message, or stop a session, Lumi asks you first.

Each check with new items starts one Lumi turn. Lumi writes one brief per item. Nothing uses a model while nothing changes.

## Keep Lumi running

```sh
vstack lumi --always-on
```

This adds the LaunchAgent `~/Library/LaunchAgents/com.github.vraspar.vstack.lumi.plist`. It restarts Lumi now, starts it at each login, and restarts it at 04:00 every day, so each day starts a new conversation. Sessions that Lumi started keep running. The LaunchAgent keeps the `PATH`, `LUMI_CHANNELS`, and `LUMI_IMESSAGE_TO` values of the shell where you ran the command. Run the command again after you change them. Its output goes to `~/.vstack/lumi.log`. `vstack uninstall` removes the LaunchAgent and ends the `lumi` and `lumi-watcher` tmux sessions.

A Claude Code sign-in ends on a set date (`claude auth status` shows it as `loginExpiresAt`), and a signed-out Lumi cannot tell you. So once an hour the watcher reads `claude auth status`. From two days before the end, and when Lumi is signed out, it sends one warning without a model: as a text to `LUMI_IMESSAGE_TO`, or, without an address, as a line in Lumi's session. After the restart at 04:00 a warning that still holds comes again. To renew, run `claude auth login` on the Mac that runs Lumi. On the first warning text, macOS may ask for permission to control Messages; allow it on the Mac that runs Lumi.

Use the same setup on the Mac mini when you move Lumi. The watcher reads status on the machine that runs it. Laptop sessions with Remote Control show through `ListAgents`; laptop Codex sessions do not.

## Run the tests

```sh
node --test lumi/test/*.test.ts
```

The tests use temporary `HOME` and `VSTACK_HOME` folders, fake `claude`, `codex`, `tmux`, and `launchctl` commands, Claude and Codex transcript fixtures, and simulated GitHub responses.
