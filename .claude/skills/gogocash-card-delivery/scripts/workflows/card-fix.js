export const meta = {
  name: 'card-fix',
  description: 'Fix an open Draft PR whose last fresh review failed, then re-review, up to 2 more rounds; startWithReview runs the review first (never merges)',
  whenToUse: 'A card whose card-build run ended FAIL, or an agent stuck after its push landed',
  phases: [
    { title: 'Fix', detail: 'fix Critical/High/Medium findings, merge main if conflicting, push' },
    { title: 'Review', detail: 'fresh-context adversarial review, one reviewer per lens' },
  ],
}

// args (JSON object):
//   card, pr     the claimed card and its Draft PR (required)
//   round        the next REVIEW round number: the fix answers round (round - 1) (required)
//   report, findings   the failed review's report path and one-line findings
//                (required unless startWithReview)
//   startWithReview    true skips the first fix and reviews the current head: use it when a
//                fix agent's push landed but the agent never returned (for example it hung in
//                a load wait), so the workflow was stopped
//   main, sp, claimLabel (required); scripts, lenses, avoid, repo, owner, project, ghUser,
//   model, coAuthor as in card-build.js
// Never edit this file while a run that may be resumed still uses it: copy it to card-fix-v2.js.

const A = args || {}
if (!A.card || !A.pr || !A.round || !A.main || !A.sp || !/^claimed:[a-z0-9._-]+$/.test(A.claimLabel || '')) {
  throw new Error('card-fix needs args.card, args.pr, args.round, args.main, args.sp and args.claimLabel (claimed:<session>)')
}
if (!A.startWithReview && !A.findings) throw new Error('card-fix needs args.findings (and args.report) unless startWithReview is true')
const N = A.card
const PR = A.pr
const MAIN = A.main
const SP = A.sp
const CLAIM = A.claimLabel
const R = A.repo || 'mygogocash/gogocash-monorepo'
const PROJ = A.project || 17
const GH_USER = A.ghUser || 'KunanonJ'
const GH = `GH_TOKEN="$(gh auth token --user ${GH_USER})"`
const MODEL = A.model || 'opus'
const COAUTHOR = A.coAuthor || 'Claude Opus 5.5 <noreply@anthropic.com>'
const AVOID = (A.avoid || []).length ? `- Never touch issues ${A.avoid.map((n) => '#' + n).join(', ')}.\n` : ''
const LENSES = (A.lenses || []).length ? A.lenses : [null]

const RULES = `HOUSE RULES (follow exactly)
- Repo ${R}. Card #${N} is ALREADY claimed by this session (label ${CLAIM}) and In progress on Project ${PROJ}. Do not change other cards. Only Project ${PROJ} is updated; never touch other boards.
- Prefix every gh call with ${GH}. If the sandbox refuses that, use plain gh (the active account must be ${GH_USER}).
${AVOID}- No production, staging, env var, Railway or database access. Add no new dependency without saying so.
- Never merge, never mark a PR ready, and never run gh pr merge. The main session merges.
- Load the skills you need: the card's area skill (gogocash-admin, gogocash-api-testing, gogocash-app-testing, gogocash-identity and so on), gogocash-ship-pr (commit, push, PR) and gogocash-issue-style. Admin redesign cards: also gogocash-admin-redesign-page when it exists, and the design guide docs/design/admin-redesign/v2/README.md.
- Use the scratch folder ${SP}/cards/${N}/ (create it).
- NEVER wait for the machine load to drop: this machine runs many agents and the load stays high (gogocash-ship-pr section 2). If the pre-push gate fails only on timeouts or flaky tests that pass when run alone, push at most 3 times in total, 2 minutes apart. If it still fails, stop and RETURN pushed false (or status failed) with the reason 'gate flaky under load', the commit sha, the failing step and the failing test names; the main session pushes it.`

const REVIEW_RULES = `REVIEWER RULES (follow exactly)
- Repo ${R}. Prefix every gh call with ${GH}. If the sandbox refuses that, use plain gh (the active account must be ${GH_USER}).
${AVOID}- No production, staging, env var, Railway or database access: judge live risk from the code, query shapes, indexes and tests.
- Never merge, never mark a PR ready or turn a Draft back, never push, and never change labels or the board. Your only GitHub write is the one PR comment below.
- NEVER wait for the machine load to drop; run what you need now.`

const VERIFY = `admin (if touched): \`npm run typecheck && npm run lint:ci && npm test\` in apps/admin; API (if touched): typecheck, lint:ci and the FULL suite through \`npm test\` in apps/api; app (if touched): the gogocash-app-testing commands; contracts (if touched): typecheck and tests; root: \`npm exec -- knip --no-progress\` (the pre-push gate refuses unused exports). Do not wait for low machine load.`

const LENS_TEXT = {
  auth: 'AUTH LENS: sign-in and session paths. Token classes and where each is accepted (gogocash-identity), account link and merge paths, server-side authorization on every route the diff adds or reaches, enumeration, replay and rate limits.',
  money: 'MONEY LENS: money paths. Amounts cut to 2 decimals, never rounded, no float math; the currency carried, never assumed THB and never summed across currencies; idempotency keys and replay; statuses only move forward; who may move money (country-scoped versus global roles); double submit and late answers.',
}

const REVIEW_SCHEMA = {
  type: 'object',
  properties: {
    verdict: { type: 'string', enum: ['PASS', 'FAIL'] },
    findings: { type: 'string' },
    report: { type: 'string' },
    head: { type: 'string' },
  },
  required: ['verdict', 'findings', 'report', 'head'],
}
const FIX_SCHEMA = {
  type: 'object',
  properties: { pushed: { type: 'boolean' }, head: { type: 'string' }, summary: { type: 'string' } },
  required: ['pushed', 'summary'],
}

const reviewPrompt = (pr, round, lens) => {
  const tag = lens ? `-${lens}` : ''
  return `You are a fresh-context ADVERSARIAL reviewer, round ${round}${lens ? `, ${lens} lens` : ''}, for Draft PR #${pr} on ${R} (card #${N}). You did not write it. Find real defects; do not rubber-stamp it.
READ-ONLY for code: no commits and no pushes. You may post ONE PR comment with your verdict.
${REVIEW_RULES}
${lens ? (LENS_TEXT[lens] || `LENS: ${lens}.`) + '\n' : ''}- Read \`gh pr view ${pr} --repo ${R} --comments\` (earlier rounds' findings and fixes), \`gh pr diff ${pr} --repo ${R}\`, and the card's spec on #${N} (the latest "Ready card", "Ready check" or "Refined spec" comment).
- Note the head sha you review (\`gh pr view ${pr} --repo ${R} --json headRefOid\`). Read code at that head with \`git -C ${MAIN} show <sha>:<path>\` after \`git -C ${MAIN} fetch origin pull/${pr}/head\` (retry on a ref-lock error). Run probes and tests in a scratch copy under ${SP}/cards/${N}/review-r${round}${tag}/, never in the repo.
- If \`gh pr view ${pr} --repo ${R} --json mergeable\` says CONFLICTING, that is a High finding: CI never runs on a conflicting PR. No CI run on the head is a High finding only when the head commit is 30 or more minutes old; a younger head is not a finding, so read the gate again before you finish.
- Protected or shared server paths (withdraw, rewards, referral, auto-pick, sign-in, anything every request runs): check the live regression FIRST. What changes for a user who never touches this feature: query plans and indexes, body limits, event-loop blocking, new failure modes?
- Confirm every earlier finding is really fixed and pinned by a test, and grep for sibling sites of the same class; a fix to one site that leaves its sibling open is a finding. Then attack:
  - correctness against every acceptance criterion;
  - roles, permissions and country scope (a country-scoped Super Admin is not global);
  - personal data and logging;
  - money (cut to 2 decimals, not rounded; no float math; currency never assumed; idempotency);
  - the piece flag or switch failing closed;
  - loading, error, empty, no-permission and unknown-outcome states, and stale cached data feeding a write or a sentence;
  - races: double submit, late answers landing on another row or panel;
  - fixtures and mocks versus the real API response shape;
  - accessibility (36px controls, focus after an action, names, live regions);
  - kit-only parts and the design-set lint (admin pages);
  - regressions to neighbouring code;
  - time-zone dependence: run the touched test folders under TZ=UTC, TZ=Asia/Bangkok and TZ=America/Los_Angeles;
  - tests that do not pin behaviour: break each key guard (mutants) and see whether a test goes red; compare test counts with a clean run.
- Check the head's \`CI / CI gate\`: \`gh api "repos/${R}/commits/<sha>/check-runs?filter=latest&per_page=100" --jq '.check_runs[] | select(.name=="CI / CI gate") | "\\(.status) \\(.conclusion)"'\`. Completed red for a reason in this PR is a High finding.
- Give every finding a severity (Critical, High, Medium or Low), its file:line, the scenario and a fix. Write the report to ${SP}/cards/${N}/review-r${round}${tag}.md.
- Post ONE PR comment: "Fresh-context review, round ${round}${lens ? ` (${lens})` : ''}: PASS/FAIL (counts), head <short sha>", with one line per finding.
RETURN: the verdict (PASS means no Critical, High or Medium findings), a one-line summary of the findings, the report path, and the head sha you reviewed.`
}

const fixPrompt = (pr, round, report, findings) => `Review round ${round} of Draft PR #${pr} (card #${N}) FAILED. The report is at ${report} (if that file is missing, read the latest "Fresh-context review" comment on the PR instead). The findings: ${findings}
${RULES}
In your isolated worktree:
- Run \`git fetch origin pull/${pr}/head\`, retrying on a ref-lock error.
- Get the PR's branch name with \`gh pr view ${pr} --repo ${R} --json headRefName\`. Create a local branch r${round}-fix-${N} from FETCH_HEAD, and push with \`git push origin HEAD:<that branch>\`.
- Run \`npm ci --no-audit --no-fund\` (fall back to \`--ignore-scripts\`). Never symlink node_modules.
- If \`gh pr view ${pr} --repo ${R} --json mergeable\` says CONFLICTING, first merge origin/main into the branch and resolve the conflicts keeping both sides' intent (CI never runs on a conflicting PR). Pinned counts such as apps/api/src/audit/api-route-inventory.spec.ts take main's number plus this PR's delta; git can auto-merge the wrong number.
- Fix EVERY Critical, High and Medium finding, plus the cheap Lows. For each fix, write a RED test, then make it GREEN. Grep for sibling sites of the same class and fix them too, so the next round does not find the same hole next door.
- Verify: ${VERIFY} Also run the touched test folders under TZ=UTC, TZ=Asia/Bangkok and TZ=America/Los_Angeles.
- Commit with "fix(<scope>): review round ${round} findings (#${N})". End the body with "Part of #${N}" and "Co-Authored-By: ${COAUTHOR}".
- Push, and confirm the remote head equals HEAD.
- Post ONE PR comment listing each finding and its fix.
Never merge or mark ready.
RETURN: pushed true/false, the new head sha, and a summary.`

async function review(pr, round) {
  const res = await parallel(LENSES.map((lens) => () =>
    agent(reviewPrompt(pr, round, lens), { label: `review #${N} r${round}${lens ? ' ' + lens : ''}`, phase: 'Review', model: MODEL, schema: REVIEW_SCHEMA })))
  if (res.some((r) => !r)) return null
  const heads = [...new Set(res.map((r) => r.head))]
  if (heads.length > 1) {
    log(`#${N} r${round}: the lenses reviewed different heads (${heads.join(', ')}); stopping, review again`)
    return { verdict: 'FAIL', mismatch: true, findings: `lenses reviewed different heads: ${heads.join(', ')}`, report: res.map((r) => r.report).join(' '), head: '' }
  }
  return {
    verdict: res.every((r) => r.verdict === 'PASS') ? 'PASS' : 'FAIL',
    findings: res.map((r, i) => (LENSES[i] ? `[${LENSES[i]}] ` : '') + r.findings).join(' | '),
    report: res.map((r) => r.report).join(' '),
    head: res[0].head,
  }
}

let report = A.report || '(none)'
let findings = A.findings || ''
let final = 'FAIL'
let reviewedHead = null
const rounds = []
for (let round = A.round; round < A.round + 2; round++) {
  let fix = { pushed: true, head: 'already pushed' }
  if (!(A.startWithReview && round === A.round)) {
    fix = await agent(fixPrompt(PR, round - 1, report, findings), { label: `fix #${N} r${round - 1}`, phase: 'Fix', isolation: 'worktree', model: MODEL, schema: FIX_SCHEMA })
  }
  if (!fix || !fix.pushed) { rounds.push({ round, fix: fix && fix.summary, pushed: false }); break }
  const rev = await review(PR, round)
  rounds.push({ round, head: rev && rev.head, verdict: rev && rev.verdict, findings: rev && rev.findings })
  if (!rev) break
  final = rev.verdict
  reviewedHead = rev.head || null
  if (rev.verdict === 'PASS' || rev.mismatch) break
  report = rev.report
  findings = rev.findings
}
return { card: N, pr: PR, final, reviewedHead, rounds }
