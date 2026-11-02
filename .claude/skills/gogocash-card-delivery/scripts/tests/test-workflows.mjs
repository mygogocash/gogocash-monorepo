// Dry runs of the three workflow scripts with stubbed agent(), parallel(), phase() and log(),
// plus a check that their shared blocks are byte-identical. No agent runs, nothing is written.
// usage: node test-workflows.mjs [workflows-dir]
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = process.argv[2] || join(dirname(fileURLToPath(import.meta.url)), '..', 'workflows')
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
let pass = 0
let failed = 0
const check = (name, cond, detail) => {
  if (cond) { pass++; console.log(`PASS  ${name}`) } else { failed++; console.log(`FAIL  ${name}${detail ? `: ${detail}` : ''}`) }
}

async function dryRun(file, scenario, extra) {
  const src = readFileSync(join(dir, file), 'utf8')
  const run = new AsyncFunction('args', 'agent', 'parallel', 'phase', 'log', src.replace(/^export const meta = /, 'const meta = '))
  const calls = []
  const problems = []
  let round = 0
  let lastRound = ''
  const agent = async (prompt, opts) => {
    calls.push(opts.label)
    if (/\$\{|undefined|\[object Object\]|\bnull\b/.test(prompt)) problems.push(`bad interpolation in ${opts.label}`)
    if (opts.label.startsWith('review')) {
      for (const must of ['REVIEWER RULES', 'GH_TOKEN="$(gh auth token --user', 'No production, staging, env var, Railway or database access',
        'Never merge, never mark a PR ready', 'NEVER wait for the machine load', 'TZ=America/Los_Angeles', '30 or more minutes old']) {
        if (!prompt.includes(must)) problems.push(`${opts.label} lacks "${must}"`)
      }
      for (const n of extra.avoid || []) if (!prompt.includes('#' + n)) problems.push(`${opts.label} lacks avoid #${n}`)
      const r = opts.label.split(' ')[2]
      if (r !== lastRound) { round++; lastRound = r }
      const ok = scenario === 'pass' || (scenario === 'fail-then-pass' && round > 1)
      const head = scenario === 'mismatch' && opts.label.endsWith('money') ? 'cafe0002' : `beef000${round}`
      return { verdict: ok ? 'PASS' : 'FAIL', findings: ok ? '0 C/H/M' : '1 Medium', report: '/sp/r.md', head }
    }
    if (opts.label.startsWith('fix') && !prompt.includes('at most 3 times in total')) problems.push(`${opts.label} lacks the 3-tries rule`)
    if (opts.label.startsWith('build') || opts.label.startsWith('finish')) {
      return { status: 'pr_open', reason: '', pr: 9999, branch: 'feat/x-1', head: 'abc', worktree: '/wt', summary: 's' }
    }
    if (opts.label.startsWith('fix')) return { pushed: true, head: 'f00', summary: 'fixed' }
    throw new Error(`unexpected agent ${opts.label}`)
  }
  const parallel = (thunks) => Promise.all(thunks.map((t) => t().catch(() => null)))
  const args = { card: 4365, title: 't', main: '/main', sp: '/sp', claimLabel: 'claimed:claude-test', ...extra }
  try {
    const out = await run(args, agent, parallel, () => {}, (m) => calls.push(`LOG ${m}`))
    return { calls, out, problems }
  } catch (e) {
    return { calls, error: e.message, problems }
  }
}

const finish = { worktree: '/wt', branch: 'feat/x-1', state: 'half done' }
const cases = [
  ['card-build.js', 'fail-then-pass', { avoid: [4812] }, (r) => r.out.final === 'PASS' && r.out.reviewedHead === 'beef0002' && r.calls.join() === 'build #4365,review #4365 r1,fix #4365 r1,review #4365 r2'],
  ['card-build.js', 'fail', { lenses: ['auth', 'money'] }, (r) => r.out.final === 'FAIL' && r.calls.filter((c) => c.startsWith('fix')).length === 2 && r.calls.filter((c) => c.startsWith('review')).length === 6],
  ['card-build.js', 'mismatch', { lenses: ['auth', 'money'] }, (r) => r.out.final === 'FAIL' && r.out.reviewedHead === null && !r.calls.some((c) => c.startsWith('fix'))],
  ['card-finish.js', 'pass', finish, (r) => r.out.final === 'PASS' && r.calls.join() === 'finish #4365,review #4365 r1'],
  ['card-finish.js', 'mismatch', { ...finish, lenses: ['auth', 'money'] }, (r) => r.out.final === 'FAIL' && !r.calls.some((c) => c.startsWith('fix'))],
  ['card-fix.js', 'fail', { pr: 9999, round: 2, report: '/r', findings: '1 Medium' }, (r) => r.out.final === 'FAIL' && r.calls.join() === 'fix #4365 r1,review #4365 r2,fix #4365 r2,review #4365 r3'],
  ['card-fix.js', 'pass', { pr: 9999, round: 3, startWithReview: true }, (r) => r.out.final === 'PASS' && r.calls.join() === 'review #4365 r3'],
  ['card-fix.js', 'mismatch', { pr: 9999, round: 2, report: '/r', findings: '1 Medium', lenses: ['auth', 'money'] }, (r) => r.out.final === 'FAIL' && r.out.reviewedHead === null && r.calls.filter((c) => c.startsWith('fix')).length === 1],
  ['card-fix.js', 'pass', { pr: 9999, round: 3 }, (r) => /needs args.findings/.test(r.error || '')],
  ['card-build.js', 'pass', { claimLabel: 'claimed:Claude X' }, (r) => /needs args.card/.test(r.error || '')],
]
for (const [file, scenario, extra, ok] of cases) {
  const r = await dryRun(file, scenario, extra)
  check(`${file} ${scenario} ${JSON.stringify(extra)}`, !r.problems.length && ok(r), r.problems.join('; ') || r.error || JSON.stringify(r.calls))
}

const blocks = {
  RULES: [/^const RULES = /m, /^const VERIFY = .*$/m],
  LENS_TEXT: [/^const LENS_TEXT = /m, /^}$/m],
  REVIEW_SCHEMA: [/^const REVIEW_SCHEMA = /m, /^const FIX_SCHEMA = /m],
  reviewPrompt: [/^const reviewPrompt = /m, /^}$/m],
  fixPrompt: [/^const fixPrompt = /m, /^RETURN: pushed.*$/m],
  review: [/^async function review/m, /^}$/m],
}
for (const [name, [start, end]] of Object.entries(blocks)) {
  const got = ['card-build.js', 'card-fix.js', 'card-finish.js'].map((f) => {
    const s = readFileSync(join(dir, f), 'utf8')
    const i = s.search(start)
    if (i < 0) return null
    const m = s.slice(i).match(end)
    return m ? s.slice(i, i + m.index + m[0].length) : null
  })
  check(`shared block ${name} is identical in all three`, got.every((g) => g !== null && g === got[0]))
}
console.log(`workflow tests: ${pass} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
