---
name: learn
description: Turn the user's corrections into lasting fixes without making the stack bigger. After a session, find what the user corrected and propose where each lesson goes. Each week, merge duplicates, delete rules that a hook now enforces, and keep each file under its size limit. Use for "learn", "reflect", "what did I correct", "tune the skills", or the weekly learning pass.
---

# Learn

Make the stack better and smaller. Each change needs the user's yes.

## 1. Find the lessons

- **Session mode** (by hand, at the end of a session): read the user's messages in this session.
- **Weekly mode:** read the user's messages of the last 7 days, by message date, in `~/.claude/projects`, `~/.codex/sessions` and `~/.codex/archived_sessions`. Also read the reviews that the user called noise or junk, so that the review skill can be tuned.
- Read only the messages that the user wrote. Skip tool results, system text and subagent records. Report each history file that you could not read.

Read each user message together with the action or reply before it. Count it as a correction only if it shows what the agent did wrong. Examples: a thing the user had to say twice, a pushback, or a fix of your output. A message sent to the wrong session is not a correction.

Group the corrections by cause. A lesson needs two instances, or one instance that cost real time. For each lesson, write what went wrong, with a short quote, the date and the session, and the cause.

## 2. Pick the strongest place

Keep a rule for one repo in that repo's docs. For a shared rule, propose one place, in this order:
1. A hook or a check that stops the mistake: a Claude Code or Codex hook, a lint rule or a script.
2. One line in a vstack skill or in `instructions/working-style.md`.
3. Memory, only for a trap that no file can hold.

A new hook or check must fail on the real past mistake and pass on one valid case. Show both results.

## 3. Keep it small

- A new line replaces an old line, or it merges two lines.
- Each skill stays under 150 lines. The working-style file stays under 60 lines.
- Find the same rule in two places (memory, skills, the working-style file, repo docs). Propose one home and delete the other copies.
- Remove a rule or a memory only after its replacement is active and covers the same sessions in Claude Code and in Codex.

## 4. Ask

Give one yes/no list, grouped by place. For each item, give:
- the lesson in one line,
- the exact change (text or diff),
- what the change deletes.

Apply only the changes that the user approves. Follow each repo's publication rules: open a PR by default, and push directly only where the repo allows it.
