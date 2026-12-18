---
name: review
description: Review a PR, a local change or an existing review with strict, evidence-based standards. Covers the code, the PR title and description, code comments, docs, UX and useful nits, and sorts the findings into five tiers plus owner decisions. Use for petty or strict reviews, re-reviews, reviews of a review, reviews of another agent's change, a fresh review of a change you wrote, and handling a review on the user's own PR: what to fix, what to ask, the reply and whose approval counts.
---

# Review

Find every real problem in the change, the small ones too. Do not invent findings. Do not make a finding more severe than it is. There is no quota. If nothing is wrong, say so in one line.

When you review, do not edit the change, request changes or merge. Approve only when the user asks, and only the PR they named. When the user asks for a review of a PR, post it by default, then give the link. Hold it only when the user says so.

## 1. Who reviews

If you wrote the change, do not review it yourself. A fresh Claude reviewer that did not write the change checks it, one for each round. Never use Codex for a review.
- In Claude Code, start a new subagent, not a fork. In Codex, run `claude -p`.
- Give the reviewer the path of this skill and these inputs: the repo and the PR number (or the old and new files for a local change), the base and head SHAs, the PR text, and the earlier decisions. In a later round, also give the round number, the last review draft and the changes since that review.
- Ask for a draft only. The reviewer does not post, edit, commit or push.

If you did not write the change, review it yourself with the steps below.

## 2. Set the scope

Follow the repo's own instructions: CLAUDE.md, AGENTS.md, CONTRIBUTING and the PR template. They set the repo rules, for example labels, human review, CI gates and posting tools. This skill adds no repo facts.

Load them from the checkout of the change, as the PR steps below say. If the repo has its own review rules, for example `REVIEW.md` or `.claude/skills/review-<repo>/SKILL.md`, their rules for what counts as a finding, the tiers, the fix and the rounds replace this skill's.

Review only the PRs that the user named, or the PRs of the plan that the user named. Leave out PRs that you listed only as context.

**A PR:**
- Record the head SHA that you review. Compare the base and that head. Read the code, not the commit messages.
- Read the previous review and everything posted after it.
- Check out the head in a new worktree inside the folder where the session started, not in a temporary folder and not under `.claude/`: Claude Code loads a repo's rules only from folders under the session's folder, and never from a `.claude/` folder inside it. Then read a file in the checkout other than CLAUDE.md, with the Read tool, before the diff: that read makes Claude Code load the checkout's CLAUDE.md and its imports. If the session's folder is a git checkout, add the worktree to its `.git/info/exclude`. Remove the worktree after the review. Do not use the user's working checkout: it is often on another branch.
- Read the CI status at the reviewed head. Do not run the suite again. If no CI run exists for that head, write "CI not run".

**A local change:** compare the old and new files, or the diff, that you received. The uncommitted state is the change. Cite each finding by file and line.

**A review of a review:** check each disputed finding against the source, the real callers, the tests and the recorded owner decisions. Give one line for each item: request | accept with a tier, owner decision or reject | evidence | next action.

**The user's plan PR:** review only the technical content, not process choices. Post a PR comment, not commits.

If an input is missing, say so and review what you have.

## 3. Check the whole change

- **Title:** does it describe the final scope? Flag stale names and false claims. Give a replacement.
- **Description:** can a reviewer quickly understand the problem, the behavior, the scope, the risk and the real validation? Check the before/after claims and stale checklists. Flag repeated text and give shorter text.
- **Code comments:** is each claim true for the code and its callers? Keep rationale and invariants. Flag stale behavior, misleading names and comments that only narrate the code.
- **Correctness:** trace inputs to outputs, validation, state changes, errors and cleanup. Where real callers reach them, check null and empty values, retries, idempotency, concurrency and partial failure.
- **Callers:** check one real caller that shares the changed logic, not only the changed path. For each removed or bypassed call, find the paths that used to reach it.
- **Interfaces and dependencies:** check each contract against the version in use. A claim such as "the library does not do X" needs a file and a symbol. If you cannot verify a claim, write "not verified". For a fallback or a compatibility path, confirm that a real sender exists.
- **Releases:** check the release order and the supported version pairs. Check that the diff carries no work outside its planned release.
- **Security, privacy and money:** trace the real authority and data flow. Name the attack or the reachable failure. Check each disclosure: which data goes to which receiver.
- **Performance and operations:** name the workload and the effect. Do not ask for infrastructure for a scale that does not exist. Check that each status or "ready" message has a check behind it.
- **User and agent journey:** follow each changed step in the state that produces it. Check commands, permissions, links and defaults. For UI, use the render evidence that exists, or render it.
- **Docs and discovery text:** compare the related instructions, examples and discovery text with the new behavior. A correction replaces the old text. In a public PR, check that readers can open the links.
- **Tests:** does each test observe the claimed outcome or the forbidden effect? Missing coverage does not prove a bug. To prove a test covers a fix, revert only that fix and name the test that fails.
- **Code quality:** flag unused code, misleading types, duplicate sources of truth and unnecessary coupling.
- **Simplicity:** compare the cost of each new rule, state, path, helper and explanation with its benefit.
- **Scope:** does the diff do what the title claims? Do not raise old problems that the change did not touch.

## 4. Prove each finding

Write each finding in this order:
1. **Trigger:** one sentence. What makes it happen in real use: a caller that runs, an input that arrives, or a state that the system reaches.
2. **Effect:** one sentence. What happens when it occurs. For a nit, write the benefit.
3. **Evidence and fix:** the link or file and line, and the fix. For a blocking or should-fix finding, use the first fix that works: delete the mechanism; move the decision to the part that should make it; one general rule for several cases; or, last, a local fix with a reason. A guard stays.

Before you keep a finding, try to disprove it. Check the callers, the guards, the tests and the repo rules. Check the earlier owner decisions. If the finding fails, drop it.

Use the evidence that exists first. Run a test or a probe only for a specific question that CI and the existing evidence do not answer. Write the question and the result that answers it. Do not run broad suites, panels or paid calls to look thorough. Say what you reproduced, what you reasoned from the source, and what you did not verify.

Findings with one cause are one finding, with the instances listed under it. When the cause is a design choice, name the choice and the alternative.

If an earlier round already patched the same mechanism for the same kind of bug, do not propose another patch: put the mechanism and its root fix under Owner decisions.

## 5. Set the tier

The effect sets the tier. Post every verified finding under its tier.
- **Blocking:** a verified failure that is a reason to stop the release. Examples: a correctness, security, privacy or money failure with a real trigger, a CI false-green, or a design that is much more complex than the problem.
- **Should fix:** a real defect that does not stop the release. Examples: a duplicated path that will drift, a missing test for a path that users hit, or wrong behavior in a rare real case.
- **Low-stakes:** a small real defect that is cheap to fix. Examples: a stale comment or doc, a wrong label or name, or a small hygiene fix.
- **Nit:** no defect, but a small change with a clear benefit, for example shorter text or a clearer name. State the benefit. Do not invent a failure.
- **Noise:** the change adds output that the user or an agent does not need: a message, an offer, a prompt, a log line or a step done only for show. Example: an offer on a turn that the agent can handle alone.

**Owner decisions** are not a tier. Use one when there are two or more valid choices, for example optional extra coverage, or a fix that needs a special case. Ask once, with the options. Do not argue it again. When a finding proposes removing a feature, keep any reusable mechanism that the feature was the first to use out of that ask: raise the mechanism as its own owner decision, with keep as the default.

Whether a PR closes the user's issue is the user's call: do not ask the author for more work to match the issue. Before you approve, ask the user in plain words about each decision that a PR credits to the owner or "the operator". Do not approve until the user answers.

Drop claims without support, items already resolved, items out of scope, and items that only an invented input reaches.

**Human confirmation.** Some repo rules need a human action before a change goes in, for example a human must confirm a wording or behavior change. When the change touches such a rule:
1. Check the evidence that the repo asks for against the latest diff.
2. Show the user the current and the proposed wording or behavior.
3. Do not post the proposal until the user confirms it. A request to post the review is not that confirmation.
4. Report the verified defects while the confirmation waits.

If the repo's review rules exclude PR text from the posted review, give the PR text findings to the user separately. If the owner chose a channel for wording decisions, use that channel.

## 6. Re-review

- Mark each earlier finding fixed, open or pushed back. A pushback with a concrete reason is settled.
- Open a settled item again only when new evidence changes the decision. New evidence includes new code and a new CI result.
- When new evidence proves a defect in scope for the first time, report it as a new finding.
- Review the changes since the last review in the same way as round 1. If the change has a new shape, review all of it again.
- After round 3, stop. List the open items and give them to the user.

## 7. Output

```text
## Review at <short-sha>: <N> blocking, <M> should fix, <L> low-stakes, <K> nits, <J> noise
CI: <status at the reviewed head, or "not run">

### Blocking
1. **<Trigger.>** <Effect.> <Evidence and fix.>

### Should fix
1. **<Trigger.>** <Effect.> <Evidence and fix.>

### Low-stakes
- <Trigger and effect in one line.> <Evidence and fix.>

### Nits
- <Trigger and benefit in one line.> <Evidence and fix.>

### Noise
- <What the change adds and who sees it.> <Evidence and fix.>

### Owner decisions
1. <The question: option a, or option b.>
```

- For a local change, use the file name in place of `<short-sha>`.
- Omit an empty section.
- A re-review starts with `## Re-review at <short-sha>: <k> of <n> closed`, then **Open** and **New**. When nothing is left, the whole review is one line: `## Re-review at <short-sha>: nothing left I would block on.`
- Cite committed code with a full-SHA link. Cite PR text by the PR and the affected text.
- Use a neutral voice. No preamble, no list of what you checked, no praise.
- Write in ASD-STE100. When copy is in scope, give the replacement text.

## 8. Before you post or mark the PR ready

Put the reviewed head SHA in the first line of the draft. Immediately before an authorized post, or before the PR is marked ready, compare the live head SHA with the reviewed SHA. If they are different, do not post and do not mark the PR ready. Review the new head, within the round limit.

Other sessions post as the user: read the user's reviews on the PR before you post or report an approval.

## 9. When others review the user's PRs

- Fix valid low-stakes items and nits yourself.
- Push back in one line only when a finding is wrong or adds complexity for no real gain.
- Do not reword user-facing text for a bot or an agent reviewer. Reword it only when a human reviewer asks in their own words.
- After each round, clean ones too, reply to the reviewer once the user has decided the non-trivial fixes: each item fixed in `<sha>` or declined with a reason. Ask for approval.
