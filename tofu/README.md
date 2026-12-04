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
vstack start codex /path/to/repo "Your task"
vstack send SESSION_ID "Your message"
vstack stop RUN_ID
```

- `start` makes a branch from the repo's default branch. It checks out the new branch in a separate folder under `~/.vstack/worktrees` and starts the tool there in the background. It prints a run ID. Find the run record and log in `~/.vstack/runs`.
- `send` resumes the tool in the session's saved folder, in the background like `start`. It prints a run ID. The reply is in the run log. Use the session ID from `list`, not the run ID. A live Claude Desktop session still needs a resume test.
- Runs can edit files in their folder: Claude Code runs in auto mode, and Codex runs in the workspace-write sandbox.
- `stop` checks the run record and asks the process that launched the tool to stop its own child. The branch, worktree and log stay in place.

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

Use Node.js 24.2 or later with npm. Sign in to Claude Code with a Claude account that supports Remote Control. Run this command to talk to Tofu in the Claude app. [Remote Control requirements](https://code.claude.com/docs/en/remote-control#requirements)

```sh
vstack tofu
```

The command installs the watcher's npm dependencies if they are missing. It starts an interactive Claude Code session named `tofu` with the Tofu skill and the local watcher. It lets Tofu read the inbox without a permission prompt.

To add iMessage or Discord, install Bun and the official channel plugins. Run `/plugin install imessage@claude-plugins-official` for iMessage or `/plugin install discord@claude-plugins-official` for Discord. Follow Anthropic's steps to configure the Discord bot. For iMessage, sign in with your Apple ID and give your terminal Full Disk Access. Approve the macOS Automation prompt on the first Messages reply. [Claude Code channels setup](https://code.claude.com/docs/en/channels#supported-channels)

List your installed chat channels in `TOFU_CHANNELS`. This example starts Tofu with both.

```sh
TOFU_CHANNELS="plugin:imessage@claude-plugins-official plugin:discord@claude-plugins-official" vstack tofu
```

Pair your Discord account after launch. To try iMessage, send a message to yourself from the same Apple ID.

During the research preview, the custom watcher needs `--dangerously-load-development-channels server:tofu-watcher`. Accept the development channel prompt in the terminal. The official plugins use `--channels`. [Claude Code channels reference](https://code.claude.com/docs/en/channels-reference#test-during-the-research-preview)

The watcher reads local status and GitHub every 60 seconds without a model. The first check is silent. It sends one notice to the Tofu session when **Needs you** changes. A GitHub read error keeps the last complete PR view for this check.

Use the same setup on the Mac mini when you move Tofu. The watcher reads status on the machine that runs it. Laptop status sync is still open.

## Run the tests

```sh
node --test tofu/test/*.test.ts
```

The tests use temporary `VSTACK_HOME` folders, fake tools, and simulated GitHub responses.
