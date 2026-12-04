# vstack

vstack gives Claude Code and Codex the same skills and working-style rules. It helps you review changes, learn from corrections, and keep track of your coding sessions and pull requests.

It has four parts:

- **Review** checks a PR, local change, or another review. If the agent wrote the change, it asks the other tool for a review: Codex reviews Claude's work, and Claude reviews Codex's.
- **Learn** finds corrections you made and proposes changes to prevent the same mistakes. You approve each change.
- **Tofu** puts your Claude Code and Codex sessions and GitHub pull requests in one inbox. It can also start, message, and stop sessions when you ask.
- **Working style** gives both tools the same rules for how to communicate, ask for decisions, and work with you.

Your repos keep their own rules. vstack adds your personal rules across them.

## Install

You need Git, Bash, Node.js 24.2 or later, and curl. Install Claude Code and Codex separately.

```sh
curl -fsSL https://raw.githubusercontent.com/vraspar/vstack/main/install.sh | bash
```

The installer clones vstack to `~/.local/share/vstack` and links the skills and the `vstack` command. It asks separately whether to install the working-style rules and Tofu status hooks. Both default to no.

If you already have a checkout, run `./install.sh` from it. This uses that checkout without cloning or pulling.

If the installer adds `~/.local/bin` to your PATH, open a new terminal to use the `vstack` command. You can also use `~/.local/bin/vstack` in the current terminal.

Without a terminal, the installer skips both optional parts. To add them later, run:

```sh
vstack setup
```

Setup adds the working-style rules and Tofu hooks while keeping your existing settings. Review and trust the new Codex hooks in `/hooks` in the CLI or **Settings > Hooks** in the app. Open a new session to use them.

## Use the skills

In Claude Code, use `/vstack:review`, `/vstack:learn`, or `/vstack:tofu`. Codex discovers the same skills and can use them when you ask.

For example:

- Ask for a review of a PR or local change. Review checks the code, docs, tests, and user experience. It reports findings by impact and reads the existing CI results.
- Ask what you corrected during a session. Learn groups the lessons and proposes changes to skills, rules, or checks.
- Ask Tofu for your inbox. It shows what needs you, what is in progress, and what is new.

See the full instructions for [review](skills/review/SKILL.md), [learn](skills/learn/SKILL.md), and [Tofu](skills/tofu/SKILL.md).

## Use Tofu

Tofu reads session status from the machine where it runs. It also reads your GitHub pull requests and checks. To see PR data, install the GitHub CLI and sign in with `gh auth login`.

```sh
vstack inbox
```

The inbox shows sessions waiting for input, PRs that need review or are ready to merge, and work still in progress. Tofu does not merge PRs. You decide when to merge.

You can also list sessions and inspect one:

```sh
vstack list
vstack status SESSION_ID
```

Add `--all` to include older sessions or `--json` for JSON output.

### Talk to Tofu

To use Tofu from the Claude app, install the optional status hooks and run:

```sh
vstack tofu
```

This starts a Claude Code Remote Control session with a local watcher. Open the session in the Claude app and ask Tofu for your inbox or to start, message, or stop a session. The watcher checks for changes every 60 seconds without using a model while it waits.

The launcher needs Claude Code on your PATH, a signed-in Claude account with Remote Control access, and npm on the first run. You can also connect iMessage or Discord. See the [Tofu guide](tofu/README.md) for setup, session controls, and current limitations.

## Update or uninstall

```sh
vstack update
```

Update pulls the installed checkout using Git's fast-forward-only mode. If it cannot fast-forward, it leaves your local work in place.

```sh
vstack uninstall
```

Uninstall removes vstack's own links, PATH blocks, rule additions, and hook entries. It keeps your other settings, backups, Tofu data, and checkouts with local work.

Before its first edit to an existing file, vstack saves a backup under `~/.local/state/vstack/backups`.

## How vstack works

vstack leaves approvals and merges to you. It asks before posting as you, spending money, or changing settings, skills, or memory that affect future sessions. Its rules also call for agents to check existing decisions and follow each repo's own instructions.

Read the [working-style rules](instructions/working-style.md) and the [design and open questions](docs/PLAN.md).