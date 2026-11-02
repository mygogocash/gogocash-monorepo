# Ticket source and primary area

Refs #3407. Every GitHub **issue** should have exactly one `source:` label and
one `area:` label, including a visible `needs-triage` value when evidence is
missing. These independent dimensions supplement the existing work-type,
priority, `solve:`, product, roadmap and workflow labels. Pull requests are
outside this backfill. GitHub organisation issue types/settings are unchanged.

## Source: what caused this ticket to be filed?

| Label                      | Evidence needed                                                                                                                                                                             |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `source: customer-report`  | The body or a referenced support record says a customer reported the problem/request. A founder testing the app is internal QA, not a customer report.                                      |
| `source: internal-finding` | Internal QA, manual audit, code review or investigation found it. This broadens “internal QA” to cover internal findings outside testing.                                                   |
| `source: monitoring-alert` | An automated health, error or security alert triggered the ticket; cite the alert/event without sensitive payloads. Adding monitoring to a product is planned work, not an alert origin.    |
| `source: planned-work`     | An explicit founder request, agreed plan or roadmap initiated the work, including feature, design and governance work. A planned QA task has this source until a separate finding is filed. |
| `source: needs-triage`     | Available evidence does not establish origin, or competing origin claims need review. This is a real classification, not a guess that all internal work is QA.                              |

Use the initiating report/request, not the latest comment, subsequent alert,
issue author, priority, topic or `bug`/`enhancement` label. Do not inherit a
source merely because two tickets are related. An explicitly planned child of
an agreed roadmap may cite that parent and its child relationship as evidence.
The legacy `customer` label means customer-facing product (app/web); preserve
it and never translate it into customer-report origin.

## Area: where is the primary deliverable or next investigation?

| Label                   | Boundary                                                                                                                            |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `area: backend`         | API, jobs, business schema/data transforms, server-side partner integration code.                                                   |
| `area: app`             | Customer native, web and mini-app screens/behavior.                                                                                 |
| `area: admin`           | Staff admin UI and operator workflows performed in admin.                                                                           |
| `area: partner-network` | Partner account/programme setup, upstream terms/eligibility and coordination. Our API integration code is backend.                  |
| `area: infra`           | Hosting, DNS/WAF, CI/build pipelines, database operations, access and backups.                                                      |
| `area: design`          | Art, design decisions, shared tokens or design-system contracts. An implemented app screen is app; `ux` alone does not mean design. |
| `area: operations`      | Grants, legal policy, marketing and repository process. Product compliance implementation belongs to its implementation area.       |
| `area: needs-triage`    | No defensible primary deliverable or competing unverified causes/areas.                                                             |

For cross-area work, select the area that owns the principal acceptance
criterion. Supporting API plumbing for an admin colour picker does not make
backend the primary area. Split independently releasable deliverables into
linked tickets when practical. For an epic spanning surfaces, use the shared
contract/design deliverable if there is one; otherwise leave primary area in
triage until it has a clear lead. There is no arbitrary backend-first ranking.

Keep all relevant legacy area/product labels as secondary context; record
additional areas in the body under “Secondary areas” and explain the primary
choice. Do not add a second `area:` label. When evidence establishes a different
primary area, replace only that classification label and preserve the others.

#3406 illustrates the distinction: its body explicitly records a customer
report, but lists Cloudflare and the LINE client as competing unverified causes.
Use `source: customer-report` + `area: needs-triage` until that diagnosis is
resolved, keeping `mobile`, `customer` and `cashback`. Do not publish customer
identifiers, IPs, contact details or screenshots in classification artifacts.

## Filing and triage

The two Markdown templates seed both dimensions with `needs-triage`. They keep
the house body shape; the customer-report template asks for the customer's
words, without requiring a code investigation. Replace the template source and
primary area with evidenced labels during triage. Markdown body fields are
instructions for humans/agents; GitHub does not turn their text into labels.
Blank issues and CLI filing remain supported, so classification is a manual
triage step, not a claim of automatic enforcement.

```bash
gh issue create --repo mygogocash/gogocash-monorepo --title "..." \
  --body-file /tmp/issue.md --label "bug" --label "source: customer-report" \
  --label "area: needs-triage"
```

Add appropriate existing type, priority, ownership and product labels as usual.
Triage newest open issues first. Search unresolved classifications with
`is:issue is:open label:"source: needs-triage"` or
`is:issue is:open label:"area: needs-triage"` in this repository.

## Inventory, dry run and safe apply

The dependency-free manual tool uses existing `gh` authentication. It does not
read credentials, install software, run CI, touch infrastructure, comment,
change issue state/ownership, or alter organisation settings. Run from the
repository root. Keep raw inventory, reviewed mappings, plans and journals
outside the checkout; they may contain private ticket text. Output files are
created with mode 0600, audit directories with 0700; existing outputs are never
overwritten.

```bash
node scripts/ops/issue-classification.mjs inventory --out /tmp/issues.json
node scripts/ops/issue-classification.mjs plan --inventory /tmp/issues.json \
  --review /tmp/review.json --state open --out /tmp/open-plan.json
node scripts/ops/issue-classification.mjs plan --inventory /tmp/issues.json \
  --state closed --out /tmp/history-plan.json
```

`inventory` reads **all** pages of issues (excluding PRs) and rejects incomplete
or duplicate pagination, including truncated label lists. The plan includes
total/open/closed counts, all before/after labels and per-dimension reasoning;
it contains no titles, body text, comments or customer data. A local review file
contains evidence-backed decisions, for example:

```json
{
  "3406": {
    "source": "source: customer-report",
    "sourceEvidence": "#3406 What: explicit member report",
    "area": "area: needs-triage",
    "areaEvidence": "#3406 Where to look: competing unverified causes"
  }
}
```

Without review, source is needs-triage. Area hints are deliberately narrow:
`api` → backend, `mobile` → app, `admin` → admin; `devops`, `ci-cd`, `backups`,
`railway`, `eas-build` → infra. One distinct hint is accepted; conflicts remain
in triage. `database`, `monitoring`, `ux`, `customer`, type/owner/product labels
are ambiguous and have no automatic mapping. Review overrides may choose an
unresolved primary area despite a legacy hint. Existing explicit classifications
are respected; unknown/conflicting classifications block that ticket. Only a
`needs-triage` classification may be replaced automatically, and only with an
explicit evidence-backed review. A rerun without that review preserves an
unresolved diagnosis even if a legacy area hint is present.

After reviewing the dry run and confirming authority for its exact scope:

```bash
node scripts/ops/issue-classification.mjs apply --plan /tmp/open-plan.json \
  --audit /tmp/issue-label-run-1 --apply
```

Apply creates only missing taxonomy labels and never renames/deletes/recolours
legacy labels. It re-fetches each issue and skips stale content, labels, state
or PRs. Additions use the additive labels API, never full-set replacement.
Only replaced fallback labels are removed. The journal records intent **before**
the request and verifies after each change, so interruption/unknown outcomes
are recoverable. Each run requires a new audit directory; a rerun must use a
fresh inventory/plan. Unrelated labels added concurrently are retained.

Rollback is a dry run unless explicitly applied:

```bash
node scripts/ops/issue-classification.mjs rollback \
  --journal /tmp/issue-label-run-1/journal.jsonl
node scripts/ops/issue-classification.mjs rollback \
  --journal /tmp/issue-label-run-1/journal.jsonl \
  --audit /tmp/issue-label-rollback-1 --apply
```

Rollback removes only this run's additions and restores removed fallbacks,
preserving unrelated later labels. It skips later classification changes for
manual review and can reconcile an interrupted write. Newly created taxonomy
definitions remain available; no repository labels are deleted. Inspect the
journal and live labels after any API error before resuming.

## Backfill scope

The initial 9 Oct 2026 inventory contained **896 issues: 167 open and 729
closed**, plus 63 existing labels. The rollout first classifies open tickets;
closed tickets are fully inventoried with a separate dry-run plan, and their
backfill is a second phase. Old tickets may have no recorded origin or may
describe obsolete areas; review evidence before resolving their fallbacks.
Report historical counts/applied counts separately. An open-only pass is not
completion of “every ticket.” No mass comments are needed. New issues created
after an inventory require a later pass.

No active issue-classification workflow was found in `.github` or `.depot`.
The legacy manual Linear-sync script is unrelated, capped at 100 open issues
and should not be used for this inventory. GitHub remains the live tracker.

Validation: `node --test scripts/ops/issue-classification.test.mjs`.

## Claim lock (not a source or area label)

`claimed:<agent-or-session>` is a workflow lock, not a `source:` or `area:`
value. The convention, including when to add and remove it, is
[docs/agents/claim-lock.md](agents/claim-lock.md). Classification inventory
and apply do not create, rename, or remove `claimed:` labels. This section
does not change source/area rules or any check.
