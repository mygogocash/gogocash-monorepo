#!/usr/bin/env node
/**
 * bots-verdict: the review gate for a PR that review-route.mjs sent to the bots.
 *
 * Founder decision "CR review: A" (1 Dec 2026): a PR that touches no money,
 * sign-in, security, privacy or founder-locked path merges when CodeRabbit and
 * Greptile have reviewed its exact head with no open Critical or Major
 * (CodeRabbit) or P0 or P1 (Greptile) finding, and `CI / CI gate` is green on
 * that head. closeout.sh still checks the gate; this script reads the bots.
 *
 * Verdicts, in this order of precedence:
 *   OPUS  a bot raised a security or privacy finding, or CodeRabbit's money,
 *         founder-locked or "Risk tier and binding review" pre-merge check did
 *         not pass: run the Opus review instead.
 *   FAIL  an open blocking finding: CodeRabbit Critical or Major, Greptile P0
 *         or P1, Qodo "Action required", or a failed secrets check. Fix it, or
 *         answer it and resolve the thread.
 *   WAIT  a bot has not reviewed the exact head yet.
 *   PASS  both bots reviewed the head and nothing blocking is open. Lower
 *         findings (CodeRabbit Minor and Trivial, Greptile P2, Qodo Medium and
 *         Low) are listed as lows for the close-out note.
 * A thread counts as open until it is resolved, outdated or not.
 *
 * Before it answers, it routes the PR again with review-route.mjs on the head it judged
 * (rules from --ref, default origin/main): a route to Opus gives OPUS, and a head that moved
 * while the files were read gives WAIT. So a push that adds a money path after the first
 * route never passes on the bots.
 *
 * Usage:
 *   node bots-verdict.mjs --pr <n> --repo-dir <checkout> [--ref origin/main] [--repo owner/name]
 *                         [--wait-minutes M] [--trigger-greptile] [--report <file.md>]
 *   node bots-verdict.mjs --pr <n> [--repo owner/name] --resolve <comment id>
 *     resolves the review thread that starts with that comment (after a fix).
 * --wait-minutes polls every 60 s while the verdict is WAIT.
 * --trigger-greptile posts "@greptileai review" once for a head Greptile has
 * not reviewed (it does not review pushes on its own here).
 * Prints one JSON line: {verdict, head, reasons, blocking, lows, notes}.
 * Exit 0 with a verdict, 2 for bad arguments or a failed GitHub read.
 */
import { rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { prFiles, route, rulesAtRef } from './review-route.mjs';

// Logins without the [bot] suffix: REST gives "coderabbitai[bot]", GraphQL "coderabbitai".
const CODERABBIT = 'coderabbitai';
const GREPTILE = 'greptile-apps';
const QODO = 'qodo-code-review';
const who = (login) => String(login ?? '').replace(/\[bot\]$/, '');
const GREPTILE_TRIGGER = '@greptileai review';

// Security or privacy wording. Every bot finding is read for it, whatever category or badge
// the bot gave it, since a bot can file "SQL injection" under Error Handling (#7344 Greptile).
// Fenced code (scripts the bot ran and their output) is left out. A false hit only sends the
// PR to Opus.
const SECURITY_TEXT = /\b(security|vulnerab\w*|exploit\w*|injection|xss|csrf|ssrf|secrets?|credentials?|privacy|pii|personal data|sensitive data|auth(?:entication|orization)? bypass|privilege escalation|cwe-\d+)\b/i;
// Money and access-control wording counts too (#7344 Greptile): "any admin can approve
// payouts" or "another member's bank account" is the Opus review's business, whatever the
// bot calls it. A RolesGuard-style class name counts; a plain "guard clause" does not.
const MONEY_TEXT = /\b(payouts?|withdraw\w*|wallets?|cashback|ledgers?|refund\w*|balances?|bank accounts?|bank details|payments?|money|debit\w*|double[- ]spend\w*|commissions?|exchange rates?|fx rates?|point balances?|idempoten\w*)\b/i;
const ACCESS_TEXT = /\b(access control|authori[sz]\w*|authenticat\w*|unauthori[sz]ed|permissions?|privileges?|idor|another (?:user|member|customer)|other (?:users|members|customers)|any (?:logged[- ]in |signed[- ]in )?(?:users?|members?|admins?) can|sign[- ]?in|log[- ]?in|sessions?|tokens?|jwt|otp)\b/i;
const GUARD_CLASS = /\b[A-Z]\w*Guard\b/;
// Abuse wording counts as well (#7344 Greptile round 6): "no rate limit, so a caller can walk
// every member id", enumeration, brute force or a denial of service. DoS is matched in its own
// case, so a list of to-dos does not count.
const ABUSE_TEXT = /\b(rate[- ]?limit\w*|enumerat\w*|walk(?:s|ing)? (?:through )?(?:every|all|each)|brute[- ]?forc\w*|denial[- ]of[- ]service|open redirect\w*|prototype pollution|xxe|(?:unsafe|insecure|untrusted) deserializ\w*|redos|attack(?:s|ers?)?|malicious\w*)\b/i;
const DOS_WORD = /\b(?:DoS|DDoS|DOS)\b/;
/** Security, privacy, money, access-control or abuse wording in a finding's prose (fenced code left out). */
export const securityWording = (body) => {
  const text = String(body ?? '').replace(/```[\s\S]*?```/g, ' ');
  return [SECURITY_TEXT, MONEY_TEXT, ACCESS_TEXT, GUARD_CLASS, ABUSE_TEXT, DOS_WORD].some((re) => re.test(text));
};

const decodeEntities = (s) => String(s).replaceAll('&#123;', '{').replaceAll('&#125;', '}').replaceAll('&quot;', '"');

/** The commit CodeRabbit's walkthrough says its last review covered, or null. */
export function codeRabbitCoveredCommit(walkthroughBody) {
  const m = /final_review_risk_coverage:(\{.*?\})\s*-->/.exec(decodeEntities(walkthroughBody ?? ''));
  if (!m) return null;
  try {
    return JSON.parse(m[1]).coveredCommitId ?? null;
  } catch {
    return null;
  }
}

/** The commit Greptile's summary says it last reviewed, or null. */
export function greptileReviewedCommit(summaryBody) {
  const tail = String(summaryBody ?? '').split('Last reviewed commit').slice(1).join('');
  const m = /\/commit\/([0-9a-f]{40})/.exec(tail);
  return m ? m[1] : null;
}

/**
 * Classify the first comment of a review thread.
 * Returns {bot, level: 'block'|'low'|null, security, label}.
 */
export function classifyFinding(login, body) {
  const author = who(login);
  const head = String(body ?? '').slice(0, 1200);
  if (author === CODERABBIT) {
    // New format: "... Major** · **Functional Correctness** · ..."
    // Old format: "_⚠️ Potential issue_ | _🟠 Major_"
    const m = /(Critical|Major|Minor|Trivial)\*\*\s*·\s*\*\*([^*]+)\*\*/.exec(head)
      ?? /_[^_]*?(Critical|Major|Minor|Trivial)_/.exec(head);
    if (!m) return { bot: 'coderabbit', level: null, security: securityWording(body), label: 'unknown severity' };
    const severity = m[1];
    const category = m[2] ?? '';
    return {
      bot: 'coderabbit',
      level: severity === 'Critical' || severity === 'Major' ? 'block' : 'low',
      security: /secur|privacy|secret|auth/i.test(category) || securityWording(body),
      label: `CodeRabbit ${severity}${category ? ` (${category.trim()})` : ''}`,
    };
  }
  if (author === GREPTILE) {
    const p = /alt="(P[0-3])"/.exec(head);
    const security = /alt="security"/i.test(head) || securityWording(body);
    if (!p) return { bot: 'greptile', level: null, security, label: 'unknown priority' };
    return {
      bot: 'greptile',
      level: p[1] === 'P0' || p[1] === 'P1' ? 'block' : 'low',
      security,
      label: `Greptile ${p[1]}${security ? ' security' : ''}`,
    };
  }
  if (author === QODO) {
    // Only the two badges seen on this repo are read; any other is an unreadable severity,
    // which blocks, as for the other bots.
    const security = securityWording(body);
    const badge = /alt="(Action required|Remediation recommended)"/i.exec(head);
    if (!badge) return { bot: 'qodo', level: null, security, label: 'unknown severity' };
    const blocking = badge[1].toLowerCase() === 'action required';
    return { bot: 'qodo', level: blocking ? 'block' : 'low', security, label: `${blocking ? 'Qodo High' : 'Qodo Medium'}${security ? ' security' : ''}` };
  }
  return { bot: null, level: null, security: false, label: author };
}

const title = (body) => {
  // Skip CodeRabbit's "Major** · **Category** · **Quick win**" line and HTML comments.
  const lines = String(body ?? '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<code>[^<]*<\/code>/g, '')
    .replace(/<[^>]+>/g, '')
    .split('\n')
    .filter((l) => !l.includes(' · '));
  for (const l of lines) {
    const bold = /\*\*([^*]{6,140})\*\*/.exec(l);
    if (bold) return bold[1].trim();
  }
  const line = lines.map((l) => l.replace(/^\s*\d+\\?\.\s*/, '').trim()).find((l) => l.length >= 6);
  return line ? line.slice(0, 140) : '';
};

/**
 * Failed or inconclusive rows of CodeRabbit's pre-merge checks table (.coderabbit.yaml
 * custom checks). These checks pass on a PR they do not apply to, so only a row that did
 * not pass says anything. A money, founder-locked or "Risk tier and binding review" row
 * that did not pass means CodeRabbit sees money, sign-in, privacy or a protected path:
 * Opus. A failed secrets row blocks.
 */
export function preMergeFindings(walkthroughBody) {
  const opus = [];
  const block = [];
  for (const line of String(walkthroughBody ?? '').split('\n')) {
    if (!line.trim().startsWith('|')) continue;
    const row = line.replace(/\s+/g, ' ').trim().slice(0, 160);
    // CodeRabbit renders the status cell as an image, e.g. ![Warning](…/pre-merge-checks-warning.svg),
    // so judge the name and status cells only, and treat anything but Passed as not passed.
    const [name = '', status = ''] = line.split('|').slice(1).map((c) => c.trim());
    // The whole cell must be the pass: "Passed", "✅ Passed" or an image whose alt text is
    // exactly Passed. "Not Passed" is not a pass (#7344 CodeRabbit).
    if (/^(?:✅\s*)?passed$|^!\[passed\]\([^)]*\)$/i.test(status)) continue;
    if (/money rule|founder[- ]locked|risk tier and binding review|neon and migrations/i.test(name)) opus.push(row);
    else if (/secrets and personal data/i.test(name)) block.push(row);
  }
  return { opus, block };
}

/**
 * The pure decision. data = {head, comments:[{user, body}], reviews:[{user, commit}],
 * threads:[{resolved, user, body, url}]}.
 */
export function evaluate(data) {
  const head = String(data.head ?? '').toLowerCase();
  const opus = [];
  const blocking = [];
  const waits = [];
  const lows = [];
  const notes = [];
  if (!/^[0-9a-f]{40}$/.test(head)) {
    return { verdict: 'WAIT', head, reasons: ['no full head sha'], blocking, lows, notes };
  }

  const crWalk = [...(data.comments ?? [])].reverse().find((c) => who(c.user) === CODERABBIT && /summarize by coderabbit\.ai|walkthrough_start/.test(c.body ?? ''));
  const crCovered = codeRabbitCoveredCommit(crWalk?.body) === head
    || (data.reviews ?? []).some((r) => who(r.user) === CODERABBIT && String(r.commit).toLowerCase() === head);
  if (!crCovered) {
    waits.push(/Reviews paused/.test(crWalk?.body ?? '')
      ? 'CodeRabbit has not reviewed this head (its reviews are paused on this PR)'
      : 'CodeRabbit has not reviewed this head');
  }
  if (crWalk && crCovered) {
    const pm = preMergeFindings(crWalk.body);
    for (const row of pm.opus) opus.push(`CodeRabbit pre-merge check did not pass: ${row}`);
    for (const row of pm.block) blocking.push(`CodeRabbit pre-merge check failed: ${row}`);
  }

  const gSummary = [...(data.comments ?? [])].reverse().find((c) => who(c.user) === GREPTILE && /greptile_summary/.test(c.body ?? ''));
  const gHead = greptileReviewedCommit(gSummary?.body);
  if (gHead !== head) waits.push(gHead ? `Greptile last reviewed ${gHead.slice(0, 8)}, not this head` : 'Greptile has not reviewed this PR');
  const score = /greptile_confidence_score:(\d)/.exec(gSummary?.body ?? '');
  if (score && gHead === head) notes.push(`Greptile confidence ${score[1]}/5`);

  for (const t of data.threads ?? []) {
    if (t.resolved) continue;
    const f = classifyFinding(t.user, t.body);
    if (!f.bot) continue;
    const ref = t.commentId ? ` [comment ${t.commentId}]` : '';
    const line = `${f.label}: ${title(t.body) || 'untitled'}${ref}${t.url ? ` (${t.url})` : ''}`;
    if (f.security) opus.push(`security, money or access finding open: ${line}`);
    else if (f.level === 'block') blocking.push(line);
    else if (f.level === 'low') lows.push(line);
    else blocking.push(`${line} (severity unreadable, treated as blocking)`);
  }

  // Findings CodeRabbit puts in a review body rather than a thread (architecture, outside the
  // diff). The whole line is read; only the reason shown is cut. Security, money or access
  // wording sends the PR to Opus whatever the severity (#7344 Greptile).
  const crHeadReview = [...(data.reviews ?? [])].reverse().find((r) => who(r.user) === CODERABBIT && String(r.commit).toLowerCase() === head);
  for (const m of String(crHeadReview?.body ?? '').matchAll(/^- \*\*(Critical|Major|Minor|Trivial)\*\* — (.*)$/gm)) {
    const text = m[2].trim();
    const line = `CodeRabbit ${m[1]} (review body): ${text.length > 140 ? `${text.slice(0, 140)}…` : text}`;
    if (securityWording(text)) opus.push(`security, money or access finding: ${line}`);
    else if (m[1] === 'Critical' || m[1] === 'Major') blocking.push(line);
    else lows.push(line);
  }

  let verdict = 'PASS';
  let reasons = ['CodeRabbit and Greptile reviewed this head; nothing blocking is open'];
  if (opus.length) [verdict, reasons] = ['OPUS', opus];
  else if (blocking.length) [verdict, reasons] = ['FAIL', blocking];
  else if (waits.length) [verdict, reasons] = ['WAIT', waits];
  return { verdict, head, reasons, blocking, lows, notes, greptileReviewed: gHead === head };
}

function gh(args, { allowFail = false } = {}) {
  const r = spawnSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) {
    if (allowFail) return null;
    throw new Error(`gh ${args.slice(0, 2).join(' ')} failed: ${(r.stderr || '').trim().slice(0, 200)}`);
  }
  return r.stdout;
}

// Every page of a REST list. `jq` must map each item and keep them all (no select), so a
// short page means the end. A list longer than 1,000 items is a failed read, never a cut one.
function ghPages(path, jq) {
  const out = [];
  for (let page = 1; page <= 10; page += 1) {
    const sep = path.includes('?') ? '&' : '?';
    const batch = JSON.parse(gh(['api', `${path}${sep}per_page=100&page=${page}`, '--jq', jq]));
    if (!Array.isArray(batch)) throw new Error(`${path}: not a list`);
    out.push(...batch);
    if (batch.length < 100) return out;
  }
  throw new Error(`${path}: more than 1,000 items`);
}

const THREADS_QUERY = `query($owner: String!, $name: String!, $pr: Int!, $after: String) {
  repository(owner: $owner, name: $name) { pullRequest(number: $pr) {
    reviewThreads(first: 100, after: $after) {
      pageInfo { hasNextPage endCursor }
      nodes { id isResolved comments(first: 1) { nodes { databaseId author { login } body url } } }
    } } } }`;

/** Review threads from a GraphQL reviewThreads page: [{id, resolved, commentId, user, body, url}]. */
export function threadsFromGraphql(json) {
  // GitHub answers many GraphQL failures with HTTP 200 and an errors list, and gh exits 0.
  // An answer without the thread list is a failed read, never "no threads".
  if (Array.isArray(json?.errors) && json.errors.length) {
    throw new Error(`GraphQL review threads: ${String(json.errors[0]?.message ?? 'error').slice(0, 200)}`);
  }
  const nodes = json?.data?.repository?.pullRequest?.reviewThreads?.nodes;
  if (!Array.isArray(nodes)) throw new Error('GraphQL review threads: no thread list in the answer');
  return nodes
    .map((t) => {
      const c = t.comments?.nodes?.[0];
      return c ? { id: t.id, resolved: Boolean(t.isResolved), commentId: c.databaseId, user: c.author?.login ?? '', body: c.body ?? '', url: c.url ?? '' } : null;
    })
    .filter(Boolean);
}

/**
 * The cursor of the next reviewThreads page, or null on the last one. An answer without
 * pageInfo, or with a next page and no cursor, is a failed read, never the last page.
 */
export function nextThreadsCursor(json) {
  const info = json?.data?.repository?.pullRequest?.reviewThreads?.pageInfo;
  if (info?.hasNextPage === false) return null;
  if (info?.hasNextPage === true && typeof info.endCursor === 'string' && info.endCursor) return info.endCursor;
  throw new Error('GraphQL review threads: no usable page info in the answer');
}

/**
 * Every review thread. GraphQL is the normal path (the Mac's gh). A cloud session's gh
 * refuses GraphQL and offers the same data at pulls/<n>/ccr/review_threads instead.
 */
function readThreads(repo, pr) {
  const [owner, name] = repo.split('/');
  const threads = [];
  let after = null;
  for (let page = 0; page < 10; page += 1) {
    const args = ['api', 'graphql', '-F', `owner=${owner}`, '-F', `name=${name}`, '-F', `pr=${pr}`, '-f', `query=${THREADS_QUERY}`];
    if (after) args.push('-f', `after=${after}`);
    const out = gh(args, { allowFail: true });
    if (out === null) return readThreadsCcr(repo, pr);
    const json = JSON.parse(out);
    threads.push(...threadsFromGraphql(json));
    after = nextThreadsCursor(json);
    if (after === null) return threads;
  }
  throw new Error('more than 1,000 review threads');
}

function readThreadsCcr(repo, pr) {
  const raw = JSON.parse(gh(['api', `repos/${repo}/pulls/${pr}/ccr/review_threads`]));
  const comments = ghPages(`repos/${repo}/pulls/${pr}/comments`, '[.[] | {id, reply: .in_reply_to_id, user: .user.login, body, url: .html_url}]');
  return threadsFromCcr(raw, comments.filter((c) => c.reply === null || c.reply === undefined));
}

/**
 * Threads from the cloud's ccr list, checked against the PR's review comments read page by
 * page: every comment that starts a thread must appear in the list, so a list cut at a page
 * boundary (the endpoint takes no paging) is a failed read, never fewer findings.
 */
export function threadsFromCcr(raw, roots) {
  if (!Array.isArray(raw)) throw new Error('ccr review threads: not a list');
  const byId = new Map(roots.map((c) => [String(c.id), c]));
  const seen = new Set();
  const threads = [];
  for (const t of raw) {
    const first = t?.comment_ids?.[0];
    if (!first) continue;
    seen.add(String(first));
    if (t.resolved) {
      threads.push({ resolved: true, commentId: first });
      continue;
    }
    const c = byId.get(String(first));
    if (!c) throw new Error(`ccr review threads: no review comment ${first}`);
    threads.push({ resolved: false, commentId: first, user: c.user ?? '', body: c.body ?? '', url: c.url ?? '' });
  }
  const missing = roots.filter((c) => !seen.has(String(c.id)));
  if (missing.length) throw new Error(`ccr review threads: ${missing.length} thread(s) missing from the list`);
  return threads;
}

/** Resolve the review thread that starts with comment <commentId> (a fix agent, after its fix). */
/**
 * Why a fix agent may not resolve this open thread, or null. A thread is resolved only after
 * a commit made since the finding (the fix's push), and a security finding is never resolved
 * by an agent: it stays open for the founder (#7344 CodeRabbit). `findingCommit` is the
 * comment's original_commit_id, `head` the PR head now.
 */
export function resolveRefusal(t, findingCommit, head) {
  const sha = /^[0-9a-f]{40}$/;
  if (!sha.test(String(findingCommit ?? '')) || !sha.test(String(head ?? ''))) return 'cannot read the commit the finding was made on, or the PR head';
  if (findingCommit === head) return 'no commit since this finding: push the fix, then resolve';
  if (classifyFinding(t.user, t.body).security) return 'a security finding stays open for the founder: reply on it instead';
  return null;
}

function resolveThread(repo, pr, commentId) {
  const t = readThreads(repo, pr).find((x) => String(x.commentId) === String(commentId));
  if (!t) throw new Error(`no review thread starts with comment ${commentId}`);
  if (t.resolved) return 'already resolved';
  const findingCommit = gh(['api', `repos/${repo}/pulls/comments/${commentId}`, '--jq', '.original_commit_id']).trim();
  const head = gh(['api', `repos/${repo}/pulls/${pr}`, '--jq', '.head.sha']).trim();
  const why = resolveRefusal(t, findingCommit, head);
  if (why) throw new Error(`not resolved: ${why}`);
  if (t.id) {
    gh(['api', 'graphql', '-f', `id=${t.id}`, '-f', 'query=mutation($id: ID!) { resolveReviewThread(input: {threadId: $id}) { thread { isResolved } } }']);
  } else {
    gh(['api', '-X', 'POST', `repos/${repo}/pulls/${pr}/ccr/comments/${commentId}/resolve`]);
  }
  return 'resolved';
}

export function collect(repo, pr) {
  const head = gh(['api', `repos/${repo}/pulls/${pr}`, '--jq', '.head.sha']).trim();
  const comments = ghPages(`repos/${repo}/issues/${pr}/comments`, '[.[] | {user: .user.login, body, created: .created_at}]');
  const reviews = ghPages(`repos/${repo}/pulls/${pr}/reviews`, '[.[] | {user: .user.login, commit: .commit_id, body}]');
  return { head, comments, reviews, threads: readThreads(repo, pr) };
}

/**
 * Bind the verdict to the route of the head it judged. `routed` is review-route's answer
 * for the files read after the verdict; `headAfter` is the PR head read after those files.
 */
export function applyRoute(v, routed, headAfter) {
  if (!routed || routed.route !== 'bots') {
    const why = routed ? routed.reasons.join('; ') : 'no route';
    return { ...v, verdict: 'OPUS', reasons: [`route on this head: ${why}`, ...v.reasons] };
  }
  if (headAfter !== v.head) {
    return { ...v, verdict: 'WAIT', reasons: [`head moved while routing (${String(v.head).slice(0, 8)} to ${String(headAfter).slice(0, 8)})`, ...v.reasons] };
  }
  return v;
}

/** The review request for one head: the trigger line, then a marker naming the head. */
export const greptileTriggerBody = (head) => `${GREPTILE_TRIGGER}\n\n<!-- bots-verdict greptile-request head:${head} -->`;

/**
 * True when this script already asked Greptile to review this exact head. Matched on the
 * head marker, not on dates: a commit made before an earlier request but pushed after it
 * still gets its own request.
 */
export function greptileAlreadyAsked(comments, head) {
  const marker = `<!-- bots-verdict greptile-request head:${head} -->`;
  return comments.some((c) => (c.body ?? '').includes(marker));
}

function triggerGreptileOnce(repo, pr, data) {
  if (greptileAlreadyAsked(data.comments, data.head)) return false;
  gh(['api', '-X', 'POST', `repos/${repo}/issues/${pr}/comments`, '-f', `body=${greptileTriggerBody(data.head)}`]);
  return true;
}

export function reportMarkdown(pr, v) {
  const list = (xs) => (xs.length ? xs.map((x) => `- ${x}`).join('\n') : '- none');
  return [
    `# Bot review gate, PR #${pr}`,
    '',
    `Verdict: **${v.verdict}** on head \`${v.head}\``,
    '',
    '## Reasons',
    list(v.reasons),
    '',
    '## Blocking findings',
    list(v.blocking),
    '',
    '## Lows (for the close-out note)',
    list(v.lows),
    '',
    ...(v.notes.length ? ['## Notes', list(v.notes), ''] : []),
  ].join('\n');
}

async function main(argv) {
  const a = { repo: 'mygogocash/gogocash-monorepo', wait: 0, trigger: false };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--pr') a.pr = argv[++i];
    else if (argv[i] === '--repo') a.repo = argv[++i];
    else if (argv[i] === '--wait-minutes') a.wait = Number(argv[++i]);
    else if (argv[i] === '--trigger-greptile') a.trigger = true;
    else if (argv[i] === '--report') a.report = argv[++i];
    else if (argv[i] === '--resolve') a.resolve = argv[++i];
    else if (argv[i] === '--repo-dir') a.repoDir = argv[++i];
    else if (argv[i] === '--ref') a.ref = argv[++i];
  }
  if (!/^\d+$/.test(String(a.pr ?? '')) || !Number.isFinite(a.wait) || a.wait < 0 || (a.resolve === undefined && !a.repoDir)) {
    process.stderr.write('Usage: node bots-verdict.mjs --pr <n> --repo-dir <checkout> [--ref origin/main] [--repo owner/name] [--wait-minutes M] [--trigger-greptile] [--report <file.md>]\n'
      + '       node bots-verdict.mjs --pr <n> [--repo owner/name] --resolve <comment id>\n');
    return 2;
  }
  if (a.resolve !== undefined) {
    if (!/^\d+$/.test(a.resolve)) {
      process.stderr.write('--resolve takes the numeric id of the thread\'s first comment\n');
      return 2;
    }
    try {
      process.stdout.write(`${JSON.stringify({ comment: Number(a.resolve), result: resolveThread(a.repo, a.pr, a.resolve) })}\n`);
      return 0;
    } catch (err) {
      process.stderr.write(`${err?.message ?? err}\n`);
      return 2;
    }
  }
  const deadline = Date.now() + a.wait * 60_000;
  let v;
  let triggered = false;
  let rulesDir = null;
  try {
    rulesDir = rulesAtRef(a.repoDir, a.ref ?? 'origin/main');
    for (;;) {
      const data = collect(a.repo, a.pr);
      v = evaluate(data);
      const files = prFiles(a.pr, a.repo);
      const headAfter = gh(['api', `repos/${a.repo}/pulls/${a.pr}`, '--jq', '.head.sha']).trim();
      v = applyRoute(v, await route(files, rulesDir), headAfter);
      if (v.verdict === 'WAIT' && a.trigger && !v.greptileReviewed && !triggered) {
        triggered = true;
        if (triggerGreptileOnce(a.repo, a.pr, data)) v.notes.push('asked Greptile to review this head');
      }
      if (v.verdict !== 'WAIT' || Date.now() >= deadline) break;
      await new Promise((r) => setTimeout(r, 60_000));
    }
  } catch (err) {
    process.stderr.write(`${err?.message ?? err}\n`);
    return 2;
  } finally {
    if (rulesDir) rmSync(rulesDir, { recursive: true, force: true });
  }
  delete v.greptileReviewed;
  if (a.report) writeFileSync(a.report, `${reportMarkdown(a.pr, v)}\n`);
  process.stdout.write(`${JSON.stringify(v)}\n`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = await main(process.argv.slice(2));
}
