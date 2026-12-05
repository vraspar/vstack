# vstack design

## Principles

- Keep personal rules in vstack. Keep project rules, facts and checks in each project.
- Use the same skill files and working-style rules in Claude Code and Codex.
- In a review, verify each finding and explain its effect. Read the existing CI results. Run a separate check only for a specific question CI does not answer.
- Use the other model for a second look at a change. The reviewer returns a draft for the author to review.
- Leave approvals, confirmations and merges to the user. Ask before changing settings, skills or memory that affect later sessions.
- Keep rules small. When a hook or check covers a rule, remove the duplicate.
- Give Tofu a read-only view of pull requests. Start, message or stop sessions on request. Keep the watcher free of model calls.

## Open questions

- How should session status reach Tofu when it runs on another machine?
- How can a watcher alert reach the user in a chat with themselves without also reaching Tofu? The iMessage plugin drops only the replies that it sent itself.
