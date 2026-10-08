// The timed cutover runbook (#3011, docs/migration/cutover-runbook.md) is the
// founder's script for the freeze, the switch and the abort (plan §9.4, and §8
// for the per-wave variant). Until #3011 RB2 binds it to the shipped commands,
// no tool exports its ledger step ids, so this file is their source: a step the
// runbook renames, drops or adds without this list fails here. So does a lost
// section anchor (issues and later runbooks link them), a missing abort-by or
// point-of-no-return line, a step without an executor or without its Gate-2
// marking, a step list run out of order (the T-60 verify, T+0, the abort, the
// reopen and the Route B rollback), a withdrawal reopen that cannot keep
// settlements shut while requests reopen, or a line that names Neon as
// anything but the fallback (Amendment A1).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const RUNBOOK_URL = new URL(
  "../../../docs/migration/cutover-runbook.md",
  import.meta.url,
);
const INDEX_URL = new URL("../../../docs/migration/README.md", import.meta.url);

/** Every section anchor, in document order. */
const ANCHORS = [
  "what-is-not-built-or-proven-yet",
  "ledger-steps",
  "1-preconditions",
  "2-choosing-the-date",
  "3-the-t-60-full-verify",
  "4-route-b-the-one-shot-timeline",
  "5-t-15-deployment-ids-and-the-precheck",
  "6-t0-the-founder-takes-the-services-down",
  "7-t10-to-t45-fence-barrier-and-the-in-window-verify",
  "8-the-abort-path-by-t45",
  "9-the-switch-and-the-point-of-no-return",
  "10-reopening-at-t75-and-after",
  "11-route-a-the-per-wave-variant",
  "12-rollback-within-30-days",
  "13-rehearsals",
  "open-founder-questions",
];

/** Every ledger step id the runbook defines, in table order. */
const STEP_IDS = [
  "cutover-go",
  "cutover-t60-verify",
  "cutover-deployment-ids",
  "cutover-precheck",
  "cutover-services-down",
  "cutover-mongo-fence",
  "sync-barrier",
  "cutover-delta-verify",
  "cutover-parity",
  "cutover-abort",
  "cutover-switch",
  "cutover-postgres-deploy",
  "cutover-smoke",
  "cutover-reopen",
  "wave-driver-fence-report",
  "wave-driver-fence-enforce",
  "wave-soak-exit",
  "cutover-rollback",
  "cutover-rehearsal-forward",
  "cutover-rehearsal-rollback",
];

/** The steps that change production: each is a Gate-2 step (plan §2.1, §15). */
const GATE_2_STEP_IDS = new Set([
  "cutover-services-down",
  "cutover-mongo-fence",
  "sync-barrier",
  "cutover-abort",
  "cutover-switch",
  "cutover-postgres-deploy",
  "cutover-reopen",
  "wave-driver-fence-report",
  "wave-driver-fence-enforce",
  "cutover-rollback",
]);

/** The Route B timeline's first column, in the plan's §9.4 order. */
const ROUTE_B_TIMES = [
  "T-7 d",
  "T-24 h",
  "T-60 min",
  "T-15 min",
  "T+0",
  "T+10",
  "T+15",
  "T+15–45",
  "T+45",
  "T+50",
  "T+60",
  "T+75",
  "After",
];

/** The Route A table's first column: the per-wave steps around the switch. */
const ROUTE_A_ROWS = [
  "T-7 d",
  "T-60",
  "T+0",
  "Window",
  "Abort",
  "Switch",
  "Soak",
];

/** The runbook text, or "" when it does not exist yet. */
function readRunbook() {
  try {
    return readFileSync(fileURLToPath(RUNBOOK_URL), "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return "";
    throw error;
  }
}

/**
 * The text with fenced blocks blanked to spaces, so a `#` comment is never a
 * heading and every offset still points into the original text.
 */
function withoutFences(text) {
  return text.replace(/^```[\s\S]*?^```/gm, (block) =>
    block.replace(/[^\n]/g, " "),
  );
}

/**
 * A heading's slug as GitHub renders it, the rule
 * scripts/check-migration-docs.mjs resolves links with.
 */
function slugOf(heading) {
  return heading
    .replace(/<[^>]*>/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, "")
    .replace(/ /g, "-");
}

/** `{ level, slug, start }` for every heading, in order. */
function headings(text) {
  const out = [];
  const body = withoutFences(text);
  for (const match of body.matchAll(/^(#{1,6})[ \t]+(.+?)[ \t#]*$/gm)) {
    out.push({
      level: match[1].length,
      slug: slugOf(match[2]),
      start: match.index,
    });
  }
  return out;
}

/**
 * The text of one section, fenced blocks included: its heading up to the next
 * heading at its level or above.
 */
function section(text, slug) {
  const all = headings(text);
  const at = all.findIndex((heading) => heading.slug === slug);
  assert.ok(at >= 0, `the runbook has no section #${slug}`);
  const next = all
    .slice(at + 1)
    .find((heading) => heading.level <= all[at].level);
  return text.slice(all[at].start, next?.start ?? text.length);
}

/** `text` with each run of whitespace as one space, so a phrase may wrap. */
function flat(text) {
  return text.replace(/\s+/g, " ");
}

/** The cells of every table row in `text` whose first cell matches `first`. */
function tableRows(text, first) {
  return text
    .split("\n")
    .filter((line) => line.startsWith("|"))
    .map((line) =>
      line
        .slice(
          1,
          line.trimEnd().endsWith("|") ? line.trimEnd().length - 1 : undefined,
        )
        .split(/(?<!\\)\|/)
        .map((cell) => cell.trim()),
    )
    .filter((cells) => first.test(cells[0] ?? ""));
}

/** An executor cell names the Founder or Automation, never the agent (plan §2.0, §15). */
function executorProblem(cell) {
  if (!/^(?:Founder|Automation)\b/.test(cell)) return "names no executor";
  if (/\bAgent\b/i.test(cell)) return "names the agent";
  return null;
}

/** The ledger step ids a table cell names. */
function stepIdsIn(cell) {
  return [...(cell ?? "").matchAll(/`([a-z0-9-]+)`/g)].map((m) => m[1]);
}

/**
 * A timeline row's executor says Gate 2 exactly when the row runs a Gate-2
 * step, so a Gate-2 step cannot lose its marking in the timeline while the
 * ledger table keeps it.
 */
function gate2Problem(executor, stepCell) {
  const runsGate2 = stepIdsIn(stepCell).some((id) => GATE_2_STEP_IDS.has(id));
  if (runsGate2 === /\bGate 2\b/.test(executor)) return null;
  return runsGate2 ? "runs a Gate-2 step without saying Gate 2" : "says Gate 2";
}

/** The first line of every numbered step in `text`, joined in order. */
function numberedSteps(text) {
  return text
    .split("\n")
    .filter((line) => /^\d+\. /.test(line))
    .join("\n");
}

/** Asserts that every `[name, pattern]` occurs in `text`, in the listed order. */
function assertInOrder(text, order, label) {
  const found = order.map(([name, pattern]) => [name, text.search(pattern)]);
  const missing = found.filter(([, at]) => at < 0).map(([name]) => name);
  assert.deepEqual(missing, [], `${label}: steps missing`);
  const positions = found.map(([, at]) => at);
  assert.deepEqual(
    positions,
    [...positions].sort((a, b) => a - b),
    `${label}: steps out of order`,
  );
}

test("the runbook has every section anchor, in order", () => {
  const present = headings(readRunbook()).map((heading) => heading.slug);
  assert.deepEqual(
    present.filter((slug) => ANCHORS.includes(slug)),
    ANCHORS,
    "section anchors missing or out of order",
  );
});

test("the ledger table lists exactly the pinned step ids, once each", () => {
  const rows = tableRows(
    section(readRunbook(), "ledger-steps"),
    /^`[a-z0-9-]+`$/,
  );
  assert.deepEqual(
    rows.map((cells) => cells[0].slice(1, -1)),
    STEP_IDS,
    "ledger step ids differ from the pinned list",
  );
});

test("every ledger step names its executor, and exactly the Gate-2 steps say Gate 2", () => {
  const rows = tableRows(
    section(readRunbook(), "ledger-steps"),
    /^`[a-z0-9-]+`$/,
  );
  const wrong = [];
  for (const cells of rows) {
    const id = cells[0].slice(1, -1);
    const executor = cells[3] ?? "";
    const problem = executorProblem(executor);
    if (problem !== null) wrong.push(`${id}: ${problem}`);
    if (/\bGate 2\b/.test(executor) !== GATE_2_STEP_IDS.has(id)) {
      wrong.push(`${id}: Gate 2 marking`);
    }
  }
  assert.deepEqual(wrong, [], "ledger rows with a wrong executor cell");
});

test("the Route B timeline runs T-7 d to After in the plan's order, each row with an executor", () => {
  const timeline = section(readRunbook(), "4-route-b-the-one-shot-timeline");
  const rows = tableRows(timeline, /^(?:T[-+]|After$)/);
  assert.deepEqual(
    rows.map((cells) => cells[0]),
    ROUTE_B_TIMES,
    "timeline rows",
  );
  const wrong = rows
    .map((cells) => [cells[0], executorProblem(cells[2] ?? "")])
    .filter(([, problem]) => problem !== null)
    .map(([time, problem]) => `${time}: ${problem}`);
  assert.deepEqual(wrong, [], "timeline rows with a wrong executor cell");
  const gate2 = rows
    .map((cells) => [cells[0], gate2Problem(cells[2] ?? "", cells[3])])
    .filter(([, problem]) => problem !== null)
    .map(([time, problem]) => `${time}: ${problem}`);
  assert.deepEqual(gate2, [], "timeline rows with a wrong Gate-2 marking");
  for (const cells of rows) {
    for (const id of stepIdsIn(cells[3])) {
      assert.ok(STEP_IDS.includes(id), `${cells[0]} names unknown step ${id}`);
    }
  }
});

test("the Route B T+0 and T+75 rows keep the plan's sub-step order", () => {
  const rows = tableRows(
    section(readRunbook(), "4-route-b-the-one-shot-timeline"),
    /^T\+(?:0|75)$/,
  );
  const cell = (time) => rows.find((cells) => cells[0] === time)?.[1] ?? "";
  assertInOrder(
    cell("T+0"),
    [
      ["hold", /\bHold on\b/],
      ["edge rule", /maintenance edge rule on/],
      ["settings", /§9\.3 settings/],
      ["worker down", /`railway down` on the worker/],
      ["api down", /then the api/],
    ],
    "the T+0 row",
  );
  assertInOrder(
    cell("T+75"),
    [
      ["maintenance off", /Maintenance off/],
      ["drain", /drain the hold/],
      ["crons", /then crons/],
      ["withdraw requests", /then withdraw requests/],
      ["settlements", /then settlements/],
      ["worker", /the worker last/],
    ],
    "the T+75 row",
  );
});

test("the Route A table names an executor and known ledger steps on every row", () => {
  const variant = section(readRunbook(), "11-route-a-the-per-wave-variant");
  const rows = tableRows(variant, /^(?!When$|-+$)\S/);
  assert.deepEqual(
    rows.map((cells) => cells[0]),
    ROUTE_A_ROWS,
    "Route A rows",
  );
  const wrong = [];
  for (const cells of rows) {
    const problem = executorProblem(cells[2] ?? "");
    if (problem !== null) wrong.push(`${cells[0]}: ${problem}`);
    const gate2 = gate2Problem(cells[2] ?? "", cells[3]);
    if (gate2 !== null) wrong.push(`${cells[0]}: ${gate2}`);
    const ids = stepIdsIn(cells[3]);
    if (ids.length === 0) wrong.push(`${cells[0]}: no ledger step`);
    for (const id of ids) {
      if (!STEP_IDS.includes(id)) wrong.push(`${cells[0]}: unknown step ${id}`);
    }
  }
  assert.deepEqual(wrong, [], "Route A rows with a wrong executor or step");
});

test("the abort-by time and the point of no return are explicit, abort-by first", () => {
  const text = readRunbook();
  const abortBy = text.search(/^\*\*Abort-by time: T\+45\.\*\*/m);
  const ponr = text.search(
    /^\*\*Point of no return: the app role's first Postgres write\.\*\*/m,
  );
  assert.ok(abortBy >= 0, "no '**Abort-by time: T+45.**' line");
  assert.ok(ponr >= 0, "no point-of-no-return line");
  assert.ok(
    abortBy < ponr,
    "the point of no return comes before the abort-by time",
  );
  const rows = tableRows(
    section(text, "4-route-b-the-one-shot-timeline"),
    /^T\+(?:15–45|50)$/,
  );
  const cell = (time) => rows.find((cells) => cells[0] === time)?.[1] ?? "";
  assert.match(
    cell("T+15–45"),
    /Abort by T\+45/,
    "the T+15–45 row has no abort-by",
  );
  assert.match(cell("T+50"), /Point of no return/, "the T+50 row has no PONR");
  // The app role has no live client before the Postgres-backed api boots at
  // T+50, so T+50 is the earliest the first write can come, never the latest.
  const switchSection = flat(
    section(text, "9-the-switch-and-the-point-of-no-return"),
  );
  assert.match(switchSection, /T\+50 at the earliest/);
  assert.doesNotMatch(switchSection, /at the latest/);
});

test("the abort is never stretched, and covers a failure since T+0, a partial T+0 and a failed switch", () => {
  const abort = flat(section(readRunbook(), "8-the-abort-path-by-t45"));
  assert.match(abort, /The window is never stretched past T\+45/);
  assert.match(abort, /any step since T\+0 failed/);
  assert.doesNotMatch(abort, /since T-15/);
  assert.match(abort, /\*\*From a partial T\+0\.\*\*/);
  assert.match(abort, /\*\*From a failed switch\.\*\*/);
  assert.match(abort, /restart it for every group from its checkpoint/);
});

test("the abort path unfences before the redeploy and reopens in the plan's order", () => {
  const steps = numberedSteps(
    section(readRunbook(), "8-the-abort-path-by-t45"),
  );
  assertInOrder(
    steps,
    [
      ["unfence", /\*\*Unfence Mongo\b/],
      ["redeploy", /\*\*Redeploy the api's T\+0 deployment id\b/],
      ["boot line", /\*\*Check the boot line\b/],
      ["maintenance off", /\*\*Maintenance off\b/],
      ["drain", /\*\*Drain the hold\b/],
      ["crons and withdrawals", /\*\*Crons and withdrawals back on\b/],
    ],
    "the abort path",
  );
});

test("the abort redeploys the T+0 ids, never the T-15 ones, and takes a wrong boot down at once", () => {
  const abort = section(readRunbook(), "8-the-abort-path-by-t45");
  const steps = abort.slice(abort.search(/^1\. /m));
  assert.match(steps, /`api_t0_deployment_id`/);
  assert.match(steps, /`worker_t0_deployment_id`/);
  assert.doesNotMatch(
    steps,
    /`(?:api|worker)_deployment_id`/,
    "the abort path redeploys a T-15 id, whose variables are the pre-window ones",
  );
  assert.match(
    flat(steps),
    /If the boot line reads anything else, `railway down` the api at once/,
  );
  // The reopen inside the abort keeps settlements shut while requests reopen.
  assertInOrder(
    flat(steps),
    [
      ["crons", /crons first/],
      [
        "requests",
        /`WITHDRAWAL_SETTLEMENTS_ENABLED=false` still set, so the boot line reads `withdrawal_requests=on withdrawal_settlements=off`/,
      ],
      ["settlements", /then settlements/],
    ],
    "the abort's reopen",
  );
});

test("the date rules cover the PlanetScale update policy, quest grace, month-end and the withdrawal SLA", () => {
  const rules = flat(section(readRunbook(), "2-choosing-the-date"));
  assert.match(rules, /PlanetScale update/, "no PlanetScale update rule");
  assert.match(
    rules,
    /UNVERIFIED until the G3 checklist/,
    "the update rule is not UNVERIFIED",
  );
  assert.match(
    rules,
    /24 h or more from the end of any quest grace period/,
    "no 24 h quest grace rule",
  );
  assert.match(rules, /24 h or more from month-end/, "no 24 h month-end rule");
  assert.match(rules, /past its SLA date/, "no withdrawal SLA rule");
});

test("the T-60 verify is a point-in-time restore to a point at least 5 minutes old, in order", () => {
  const text = section(readRunbook(), "3-the-t-60-full-verify");
  const verify = flat(text);
  assert.match(verify, /point-in-time restore/);
  assert.match(verify, /at least 5 minutes old/);
  assert.match(verify, /spike S4/);
  assert.match(verify, /`sync-barrier`/);
  // The 5 minutes run from the restore point (the applying group's commit),
  // which trails the barrier's write by the bridge lag.
  assert.match(
    verify,
    /from that group's commit, not from the barrier's write/,
  );
  assert.match(verify, /open question 2 is answered as recommended/);
  assertInOrder(
    numberedSteps(text),
    [
      ["barrier", /\*\*Write the barrier\b/],
      ["lag 0", /\*\*Wait for lag 0\b/],
      [
        "5 minutes",
        /\*\*Wait until the restore point is at least 5 minutes old\b/,
      ],
      ["restore", /\*\*Restore\b/],
      ["suite", /\*\*Run the full suite\b/],
      ["delete", /\*\*Delete the restored branch\b/],
    ],
    "the T-60 verify",
  );
});

test("T-15 records both deployment ids, and T+0 takes the worker down before the api and checks REMOVED", () => {
  const text = readRunbook();
  const t15 = section(text, "5-t-15-deployment-ids-and-the-precheck");
  assert.match(t15, /`api_deployment_id`/);
  assert.match(t15, /`worker_deployment_id`/);
  const t0 = section(text, "6-t0-the-founder-takes-the-services-down");
  const worker = t0.indexOf("railway down -s gogocash-worker -e production -y");
  const api = t0.indexOf("railway down -s gogocash-api -e production -y");
  assert.ok(
    worker >= 0 && api >= 0,
    "the T+0 section lacks a railway down command",
  );
  assert.ok(worker < api, "the api goes down before the worker");
  assert.match(t0, /`REMOVED`/, "no REMOVED confirmation");
});

test("T+0 runs hold, edge rule, settings, the T+0 ids, then the services down, in that order", () => {
  const t0 = section(readRunbook(), "6-t0-the-founder-takes-the-services-down");
  assertInOrder(
    numberedSteps(t0),
    [
      ["hold", /\*\*Hold on\b/],
      ["edge rule", /\*\*Maintenance edge rule on\b/],
      ["settings", /\*\*The §9\.3 settings\b/],
      ["T+0 ids", /\*\*Record the T\+0 deployment ids\b/],
      ["services down", /\*\*Take the worker down, then the api\b/],
      ["removed", /\*\*Confirm `REMOVED`/],
    ],
    "T+0",
  );
  const body = flat(t0);
  assert.match(body, /`api_t0_deployment_id`/);
  assert.match(body, /`worker_t0_deployment_id`/);
});

test("T+0 turns both split withdrawal switches off, so the reopen can bring requests back before settlements", () => {
  const text = readRunbook();
  // withdraw-gate.ts: requests and settlements are each the master AND their
  // own switch, so restoring the master alone reopens both in one redeploy.
  const t0 = flat(section(text, "6-t0-the-founder-takes-the-services-down"));
  assert.match(t0, /`WITHDRAWAL_REQUESTS_ENABLED=false`/);
  assert.match(t0, /`WITHDRAWAL_SETTLEMENTS_ENABLED=false`/);
  assert.match(t0, /`PRODUCTION_CLOSED_TEST_MODE=false`/);
  assert.match(t0, /pre-window state of every variable this change sets/);
  const reopen = section(text, "10-reopening-at-t75-and-after");
  assertInOrder(
    numberedSteps(reopen),
    [
      ["maintenance off", /\*\*Maintenance off\b/],
      ["drain", /\*\*Drain the hold\b/],
      ["crons", /\*\*Crons back on\b/],
      ["withdraw requests", /\*\*Withdraw requests back on\b/],
      ["settlements", /\*\*Settlements back on\b/],
      ["worker", /\*\*The worker last\b/],
      ["ssv", /\*\*SSV issuance resumed\b/],
    ],
    "the reopen",
  );
  assert.match(
    flat(reopen),
    /`WITHDRAWAL_SETTLEMENTS_ENABLED=false` still set\. [^.]*`withdrawal_requests=on withdrawal_settlements=off`/,
  );
  const wave = flat(section(text, "11-route-a-the-per-wave-variant"));
  assert.match(wave, /`WITHDRAWAL_SETTLEMENTS_ENABLED=false`/);
  const notBuilt = flat(section(text, "what-is-not-built-or-proven-yet"));
  assert.match(notBuilt, /`apps\/api\/src\/audit\/freeze-manifest\.ts`/);
});

test("the rollback points to bin/flip.ts rollback / #3389 and the plan's §8 rollback steps", () => {
  const rollback = flat(section(readRunbook(), "12-rollback-within-30-days"));
  assert.match(rollback, /bin\/flip\.ts rollback/);
  assert.match(rollback, /#3389/);
  assert.match(rollback, /#3016 V6c/);
  assert.match(
    rollback,
    /\]\(\.\/zero-loss-plan\.md#8-route-a-per-domain-flip-the-approved-strangler-default\)/,
  );
});

test("the Route B rollback holds and takes the services down before it fences Postgres", () => {
  const text = readRunbook();
  // §8 step 1 fences Postgres; with the Postgres-backed api still serving,
  // every write would fail with a permission error instead of the maintenance
  // contract, and an edge-held postback could be lost.
  assertInOrder(
    numberedSteps(section(text, "12-rollback-within-30-days")),
    [
      ["hold", /\*\*Hold on\b/],
      ["maintenance", /\*\*Maintenance on\b/],
      [
        "services down",
        /\*\*Take the Postgres-backed worker down, then the api\b/,
      ],
      ["fence", /\*\*Fence Postgres\b/],
      ["mongo deploy", /\*\*Deploy the Mongo build\b/],
      ["reopen", /\*\*Reopen\b/],
    ],
    "the Route B rollback",
  );
  assert.match(
    flat(section(text, "open-founder-questions")),
    /\*\*The Route B rollback order\.\*\*/,
  );
});

test("the rehearsals are 2 forward and 2 rollback, under write load, with a reverse kill-and-resume", () => {
  const rehearsals = flat(section(readRunbook(), "13-rehearsals"));
  assert.match(rehearsals, /2 forward and 2 rollback/);
  assert.match(rehearsals, /under write load/);
  assert.match(rehearsals, /kill-and-resume/);
  assert.match(rehearsals, /`cutover-rehearsal-forward`/);
  assert.match(rehearsals, /`cutover-rehearsal-rollback`/);
});

test("shipped commands and #3389 / #3398 CLIs are named", () => {
  const text = flat(readRunbook());
  assert.match(text, /bin\/flip\.ts flip/);
  assert.match(text, /bin\/flip\.ts rollback/);
  assert.match(text, /dry-run is the default/);
  assert.match(text, /--confirm-plan-digest/);
  assert.match(text, /npm run cutover:precheck -w gogocash-api/);
  assert.match(text, /npm run parity:all-users -w @gogocash\/migration-compare/);
  assert.match(text, /npm run audit:maintenance-crawl -w gogocash-api/);
  assert.match(text, /INBOUND_HOLD_ENABLED=1/);
  assert.match(text, /DB_SHADOW=postgres/);
  assert.match(text, /node bin\/sync-bridge\.ts reverse-run/);
  assert.match(text, /sync-bridge erasure-replay/);
  assert.match(text, /runErasureReplay/);
  assert.doesNotMatch(text, /CLI placeholder — waiting on #3389/);
});

test("the runbook targets PlanetScale and names Neon only as the fallback", () => {
  const text = readRunbook();
  assert.match(flat(text), /PlanetScale Postgres 18/);
  const offending = text
    .split("\n")
    .map((line, index) => ({ line, number: index + 1 }))
    .filter(
      ({ line }) =>
        /\bneon/i.test(line) &&
        (!/fallback/i.test(line) || /\b(?:target|primary)\b/i.test(line)),
    )
    .map(({ number }) => number);
  assert.deepEqual(
    offending,
    [],
    "lines that name Neon without calling it the fallback, or beside the target",
  );
  assert.match(flat(text), /Neon is only the fallback\./);
});

test("the runbook holds no URL, hostname, IP address, email or reference variable", () => {
  const rules = [
    ["url", /\b[a-z][a-z0-9+.-]*:\/\/|\bwww\./i],
    ["railway host", /railway\.(?:app|internal)/i],
    [
      "hostname",
      /\b(?:[a-z0-9-]+\.)+(?:com|co|net|org|io|dev|app|cloud|ai|tech|th)\b(?!\.[a-z0-9])/i,
    ],
    ["ip address", /\b\d{1,3}(?:\.\d{1,3}){3}\b|\blocalhost\b/i],
    ["email", /[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}\b/i],
    ["reference variable", /\$\{\{/],
  ];
  const hits = [];
  readRunbook()
    .split("\n")
    .forEach((line, index) => {
      for (const [rule, pattern] of rules) {
        if (pattern.test(line)) hits.push(`${index + 1}: ${rule}`);
      }
    });
  assert.deepEqual(hits, [], "lines that look like a hostname or credential");
});

test("docs/migration/README.md links the runbook", () => {
  const index = readFileSync(fileURLToPath(INDEX_URL), "utf8");
  assert.match(
    index,
    /\]\(\.\/cutover-runbook\.md(?:#[^)]*)?\)/,
    "README.md does not link ./cutover-runbook.md",
  );
});
