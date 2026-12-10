Adapted from google/elephant-goldfish-model v0.2.0 `skills/egm-resolve/SKILL.md`, steps 2 and 3 only (Apache-2.0). Changes: the intake step, the interactive resolution gate and the synchronization step left out; a short intro names the inputs; ESCALATE items go to the founder instead of the user; the report is named `design_review_report.md` (title "Annotated Design Review Report") and saved in the session scratchpad or the gitignored `.verify-evidence/`, never a tracked path; a drift finding names the side that is wrong (the document or the code) before any fix, and goes to ESCALATE when no evidence the reviewer could read shows which side is intended; a code fix is listed as a follow-up and put in the founder's next batch, never filed unasked; a gap an agent reader with no project history needs is a PROPOSE FIX, not an ESCALATE; when every reader has the project history, such a gap that the reviewer rated a Nit is a DECLINE, never on a Decision Brief, and a higher-rated one stands and gets a PROPOSE FIX; a fix that would make one of the founder's choices goes to him before it is applied; "You wrote the document under review." became a condition ("If you wrote the document under review, ...").

# Triage the findings

Run this in the main session after every reviewer has reported. It works from
three inputs:

*   **`TargetFile`**: the path of the document the reviewers read.
*   **`LineRange`**: the line numbers they read, or `full file`.
*   **`FindingsList`**: every reviewer's findings, as one flat list.

## Evaluate & Categorize

Give each finding exactly one category:

*   **CONTEST**: The critique is inaccurate or relies on a misunderstanding of
    the codebase. Cite evidence that the reviewer could read: a file and
    symbol, or a decision recorded in the document.
*   **ESCALATE**: The critique is inaccurate, but the evidence is outside every
    file the reviewer could read (for example, a team convention or a verbal
    decision). State that fact. Do not fix the finding. Give it to the founder,
    as [SKILL.md](SKILL.md) says. Use it too for a drift finding when nothing
    the reviewer could read shows whether the document or the code is the
    intended one.
*   **PROPOSE FIX**: The critique is valid. Define precise textual replacements
    or structural formatting adjustments to resolve the gap. A drift finding
    first names the side that is wrong. A stale document (the code changed on
    purpose, shown by a commit, PR or recorded decision) gets a document fix.
    Code that left out or changed what the document still requires needs a
    code fix: list it in the report as a code follow-up and put it in the
    founder's next batch (see "What goes to the founder" in
    [SKILL.md](SKILL.md)); file a ticket or open a PR only when he asks. For
    code-side drift, never edit the document to match the code. If the fix
    would make a choice that is the founder's (same section), put it to him
    and apply it only after he answers.
*   **DECLINE**: The finding is a Nit. Record it. Do not fix it. You can use
    PROPOSE FIX for a Nit if the fix is worth it.

Apply these rules:

*   **A contest must be checkable.** "This was intentional" is not evidence.
    If you cannot cite evidence the reviewer could read, use ESCALATE or
    PROPOSE FIX.
*   **Do not add context only to satisfy a reviewer.** Add context when the
    document's next reader needs it. When that reader is an agent with no
    project history (the builder of a Plan, a brief, a runbook an agent runs),
    a gap it needs is a PROPOSE FIX. When every reader already has the project
    history, a gap only a zero-context reader would hit is a DECLINE if the
    reviewer rated it a Nit: name who reads the document. A higher-rated one
    stands and gets a PROPOSE FIX. Never use this route on a Decision Brief:
    its review checks that a terse "A" approves what the brief means.
*   **Do not contest a comprehension gap.** If a fresh reader could not follow
    the document, the document is missing context.
*   **Do not change a severity.** If you think a Blocker is a Nit, CONTEST it
    and state the reason.
*   If you wrote the document under review, a wish to contest is not evidence
    that the reviewer is wrong.

## Report Fixes

Construct the final report and save it as `design_review_report.md` in the
session scratchpad, or under the gitignored `.verify-evidence/<branch>/`. Never
save it in a tracked path. Use this layout:

```markdown
# Annotated Design Review Report

**Target:** `[TargetFile]` (`[LineRange]`)

## Prioritized Findings & AI Suggestions

{{range findings, ordered by Severity}}
### [Issue 1] [`[ReviewerPersona]`] - Severity: [Blocker | Major | Nit]
*   **Affected Scope:** [Lines Start-End]([RelativePath]#L[Start]-L[End]) ([Sub-header])
*   **Discrepancy Description:** [copied from FindingsList]
*   **Rationale:** [copied from FindingsList]
*   ***AI Suggestion:*** [CONTEST | ESCALATE | PROPOSE FIX | DECLINE]
*   ***Justification:*** [Detailed reason]
*   ***Proposed Edit:***
    *   Location: [Line/Header]
    *   Change: [Precise replacement string or deletion note]
{{end}}
```
