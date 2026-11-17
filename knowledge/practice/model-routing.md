---
type: Directive
title: Model routing across AI tools
description: Which AI tool and model does which work, from the provider rules and tier table of 16 Nov 2026 (#6338), and which instruction files each tool reads.
tags: [audience:internal, practice]
timestamp: 2026-11-16T00:00:00Z
---

# Model routing across AI tools

The founder runs several AI tools with different billing. Route each task to the
cheapest model that can do it well, and keep the strongest models for judgment.
This refines [context-headroom](./context-headroom.md) pillar 7: fan-out also
picks the model, not only the number of agents.

## The tools

| Tool | T3 provider | Models in use | Limits seen on 16 Nov 2026 | Role |
| --- | --- | --- | --- | --- |
| Claude Code | `claudeAgent` | Opus 5.5, Sonnet 5.5, Haiku 5.5, Fable 5.2 | One 5-hour window shared by every session on the same login. It ran out at about 17:27 and stalled the coordinator for about 40 minutes | Coordination, and reviews of money, security, founder-locked and privacy work |
| Orca | none (Orca CLI) | Claude Code on separate review accounts | One review per account at a time | Claude reviews and their re-checks |
| Cursor | `cursor` | grok-4.7 (high, xhigh), composer-2.5 | Weekly quota | Tier A and B builds; tier D reviews |
| Grok | `grok` | grok-4.7 (high) | Weekly quota | Tier C builds |
| Antigravity | `antigravity` | Gemini 4 Hydrogen, gemini-3.8-flash-high; Gemini 4 Argon when it is back | Argon's weekly quota drained in about an hour (about five tasks); out until about 21 Nov. A run stops on a background wait or a test-lock wait | Tier D builds, tier C reviews, the read-only first pass on tier A |

## Provider rules (founder, 16 Nov 2026)

1. Work that needs a Claude model runs on Claude Code (`claudeAgent`) or on
   Orca's Claude review accounts, never on Antigravity's or Cursor's Claude
   models. Antigravity is for Gemini only.
2. Claude reviews money, security, founder-locked paths and privacy, and does
   not build them. Privacy is Sonnet 5.5 high unless the change also touches
   money or security, which makes it Opus 5.5.
3. The reviewer is a different provider from the builder. Gemini never
   reviews a Gemini build.
4. Gemini runs short, foreground work only (about 20 minutes or less) and
   stops at a local commit.
5. Keep about 5% of the Claude window in reserve. At most 2 Claude reviews
   per 5-hour block per account, and at most 1 of them Opus 5.5 xhigh. If one
   review burns more than about 25% of the window, drop the next block to 1.
6. Claude reviews run on Orca review accounts, never on the coordinator's
   login or another machine's. Select the account, launch, and confirm the
   new session's profile before switching accounts again.

## Tiers (#6338, 16 Nov 2026)

A is money, security and founder-locked paths. B is privacy and auth. C is
ordinary code. D is docs, Plans, inventories and Lows.

| Tier | Build | First pass | Review |
| --- | --- | --- | --- |
| A | Cursor grok-4.7 xhigh | Gemini Hydrogen high, short, read-only | Claude Opus 5.5 high. xhigh only where the notes say so |
| B | Cursor grok-4.7 high | none | Claude Sonnet 5.5 high |
| C | Grok grok-4.7 high. Gemini Hydrogen high for a short Part | none | Gemini Hydrogen high. Cursor grok-4.7 high if Gemini built it |
| D | Gemini Hydrogen medium, or flash for a short note | none | Cursor composer-2.5 |

## While Cursor and Grok are short on credit (founder, 17 Nov 2026)

These rules apply until Cursor has credit again. Then tier A and B builds go back to Cursor, and Claude only reviews.

1. **New builds run on Orca's Claude Max accounts** (founder, 08:10).
   - Tier C is built by Claude Sonnet 5.5 high.
   - It is reviewed by Gemini Hydrogen, or by Cursor composer-2.5 if Gemini stalls and Cursor still has credit.
   - Builds already running on Cursor or Grok finish.
2. **Tier A and B: "Claude builds, Claude reviews"** (founder, 08:12). This replaces provider rules 2 and 3 for these Parts while it lasts.
   - **The builder** is Claude Sonnet 5.5 high, or Opus 5.5 high for the hardest Parts, on one Orca account.
   - **A read-only Gemini Hydrogen first pass is required.** If Gemini stalls, use Cursor composer-2.5 while Cursor has credit. If neither is available, the review waits, and the founder is told.
   - **The reviewer** is Claude Opus 5.5 on a different account, in a fresh session that never saw the build. Privacy stays Sonnet 5.5 unless the Part also touches money or security. xhigh only where the notes say so, and at most one Opus xhigh per account per block.
   - **The PR body and the review brief** say that the builder and reviewer are the same provider by this decision, and name both accounts by their short label.
3. **Unchanged:**
   - two fix rounds, then park;
   - founder-locked merges are the founder's;
   - reviews come before builds in every account's 5-hour block;
   - about 5% of each account is kept in reserve.

Also:

| Work | Route to |
| --- | --- |
| Code search, log reading, CI triage, summaries | Gemini Hydrogen, or gemini-3.8-flash-high for a short note |
| One bounded, high-stakes question (money correctness, a root cause after other models failed, a migration plan) | Claude Fable 5.2 as an advisor, on Claude Code; at most about once a day |
| One-line fixes and single lookups | Whichever agent is already running |

Fable 5.2 is the scarcest resource. Use it as an advisor with a short brief
that carries only verified facts and the relevant files. A full Fable lead
session needs founder approval.

## What each tool reads

| Tool | Instruction files | Cut |
| --- | --- | --- |
| Claude Code (`claudeAgent`, Orca, super.engineering's Claude terminals) | `CLAUDE.md` | none known |
| Cursor CLI | `AGENTS.md` and `CLAUDE.md` at the root, plus `.cursor/rules` | none known |
| Grok CLI 1.0.87 | `Agents.md`, `Claude.md`, `AGENT.md`, `AGENTS.md`, from the repo root to the working directory | 10,000 characters per file |
| Antigravity 2.32.1 | `GEMINI.md`, `AGENTS.md`, `.agents/rules/*.md` | 24,000 bytes per file, on a line boundary, inside a 20,000-token rules budget |

Every tool above reads `AGENTS.md` or `CLAUDE.md`, so no pointer file is
needed. Both files are generated from `knowledge/`
(`npm run knowledge:generate`). Grok cuts `AGENTS.md` at 10,000 characters,
so the lessons pointer and the Hard rules must stay in that first part;
`npm run knowledge:check` fails if they do not.

## Delegation rules

1. **Self-contained briefs.** A delegated agent has no conversation history.
   State files, scope, non-goals and the exact output shape, in under 300 words.
2. **Read-only by default.** Reviews and research never edit. Building agents
   use `isolation: 'worktree'`; no two writers on the same files.
3. **Verify before relying.** The lead agent re-checks key claims against the
   code and re-runs the tests. A delegated PASS is never a receipt on its own;
   line numbers from delegated reports are often off.
4. **Helpers never act.** No commit, push, merge, deploy, production data
   access or secret handling by a delegated agent.
5. **Cheap first, expensive last.** Map with Flash, then hand the verified map
   to the stronger model, so the expensive context stays small.
6. **Hand off before the limit.** When Claude Code nears its 5-hour limit, the
   lead writes a short handoff note (objective, decisions, branch, open
   questions) so Cursor Auto resumes without replaying the whole thread.

## When not to delegate

A task smaller than its brief: a lookup, a one-line fix, a question the lead
already has the context for. Writing and checking the brief would cost more
than doing it.
