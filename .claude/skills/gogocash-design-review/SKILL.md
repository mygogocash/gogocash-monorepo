---
name: gogocash-design-review
description: >
  Hand-run only: start it with /gogocash-design-review; the model never loads
  it on its own. Fresh-context, read-only reviewers check a document before
  anyone builds from it or acts on it. Use it on Large-tier work (a
  Standard-tier Plan gets one reviewer): to check that
  a Large ticket's Plan is ready to build before its builder starts, that a doc
  someone must act on can be followed without its author, or that a design or
  plan doc still matches the code. Adapted from google/elephant-goldfish-model
  v0.2.0 (Apache-2.0).
disable-model-invocation: true
---

# Design review

Adapted from google/elephant-goldfish-model v0.2.0 (commit `95a088f`), Apache-2.0. See [LICENSE](LICENSE). Each adapted file names its upstream path and what changed on its first line.

A reviewer with a fresh context reads a document the way its next reader will:
with none of the history behind it. Each reviewer is a read-only subagent. The
session that owns the document then sorts what they found. Upstream calls the
reviewers Goldfish and that session the Elephant.

## When to use it

Hand-run only: `disable-model-invocation: true` stops the model from starting
it on its own. Start it with `/gogocash-design-review`. It has three uses:

1. **Implementation readiness.** A Large ticket's Plan, before its builder
   starts: can a builder who has never seen the ticket build it without making
   a design choice?
2. **Comprehension.** A doc someone must act on, such as a Plan, a runbook, a
   handover or a Decision Brief: can a reader with no project history follow
   it? For a Decision Brief, the reviewer's paraphrase shows whether a terse
   "A" would approve what the brief means.
3. **Drift.** A design or plan doc, or a skill or knowledge page
   (`.claude/skills/`, `knowledge/`), against the code: does the code still do
   what the doc says?

## Large-tier work; a Standard Plan gets one reviewer

Upstream, one run of six reviewers cost 176,520 tokens. Run the full review on
Large-tier work only (`CLAUDE.md` section 4). A Standard-tier Plan uses the
implementation-readiness reviewer alone. Trivial and Small work gets no run. A
Decision Brief check follows the tier of the work it decides. A skill-drift
sweep has no tier: run it when asked.

## Pick the reviewers and the standard

| Use | Reviewers | Standard |
| --- | --- | --- |
| Implementation readiness | [implementation-readiness](reviewers/implementation-readiness.md) and [comprehension](reviewers/comprehension.md) | [implementation-readiness](standards/implementation-readiness.md) |
| Comprehension | [comprehension](reviewers/comprehension.md) | by target, below |
| Drift | [drift-report](reviewers/drift-report.md) | by target, below |

The standard follows the target. A plan or task list uses
[implementation-readiness](standards/implementation-readiness.md) (the
Zero-Decision Rule). A doc that describes code that already exists uses
[re-implementation](standards/re-implementation.md) (the Zero-Assumption Rule).

## Brief the reviewers

Reviewers are read-only. In Claude Code, each one is an `Agent` call with
`subagent_type: "Explore"`, `model: "opus"` and `run_in_background: false`
(`gogocash-founder-decisions`: Opus reviews, and `model` is passed explicitly).
Launch them all in one message, so they run in parallel and the session waits
for every report.
Each reviewer file also forbids writes and state-changing commands, in case its
agent can run commands.

Each brief holds four things:

1. **Its reviewer file as its instructions.** Tell it to read the file first
   and follow it exactly.
2. **The target path and line range** (or `full file`). A Plan comment lives
   on GitHub: save its body to a file in the session scratchpad first, so every
   reviewer reads the same text and line numbers point at a fixed copy.
3. **The standard** that fits the target (above).
4. **The GoGoCash rules the target depends on**: the skills, `knowledge/`
   pages or `CLAUDE.md` sections that govern what it changes, for example
   `gogocash-money-write` for a Plan that moves money.

Give paths and facts, never your own view of the document: a reviewer told what
to think tends to confirm it.

```text
Read .claude/skills/gogocash-design-review/reviewers/<reviewer>.md first and follow it exactly.

Target: <file or directory>, lines <start>-<end> (or: full file)
Code at: <checkout path>, commit <full SHA from git rev-parse HEAD> on <branch>
Standard: .claude/skills/gogocash-design-review/standards/<standard>.md
GoGoCash rules the target depends on (a detail they require that the target leaves out is a gap): <paths>

Read only. Thoroughness: very thorough. Return your findings as your final message.
```

## Where reports go

Reviewers write nothing. The main session saves each reviewer's report and the
triage report in the session scratchpad, or under the gitignored
`.verify-evidence/<branch>/`. Never save one in a tracked path.

## Triage

Sort every finding with [triage.md](triage.md): CONTEST, ESCALATE, PROPOSE FIX
or DECLINE, then write the report in its layout. Triage in the session that
wrote the document when you can: it remembers why each choice was made. For a
Plan, apply each document fix to the Plan, keep each code fix in the report as
a code follow-up ([triage.md](triage.md)), and send each ESCALATE to the
founder.
The builder starts only after the founder has answered every ESCALATE and each
answer that changes the Plan is in it.

## ESCALATE goes to the founder

An ESCALATE finding rests on a fact no reviewer could read, such as a team
convention or a spoken decision. First check `gogocash-founder-decisions` and
its `references/precedents.md`: never re-ask a recorded decision. If the fact
is recorded there, cite that row: a reviewer could read it, so the finding is
not an ESCALATE. Otherwise put the finding to the founder in the shape, words
and timing that `gogocash-founder-decisions` Step 3 sets, with one recommended
option. The options are usually: A, add the fact to the document; B, confirm it
and change nothing.

## Not vendored

- the plugin;
- bootstrap and lite, which run commands and write files;
- brainstorm and draft, which ask one question per turn;
- the synthesizer;
- the interactive resolve gate;
- the BRAINSTORM modes;
- the Codex and plugin-root preflight lines.
