/** Parse a model verdict and render the file the post job comments. */

export const COMMENT_CAP = 65536;

const VERDICT_LINE = /^(VERDICT: PASS|VERDICT: FAIL|NO VERDICT \((.+)\))$/;
const HEAD_LINE = /^[0-9a-f]{40}$/;

/**
 * What a model may put before a severity word: a bullet, a number, a heading,
 * a quote, a table bar, a bracket, a task box, emphasis or an HTML tag.
 */
const MARKER = /^(?:\s+|[-*+\u2022\u00b7\u2013\u2014]|\d{1,3}[.)]|[A-Za-z][.)](?=\s)|#{1,6}|>|\||\[[ xX]?\](?=\s)|[[({]|[*_~`]+|<\/?[A-Za-z][^>]{0,40}>)/;
/** A label such as "Severity:" or "Risk level -" in front of the word. */
const LABEL = /^(?:severity|sev|priority|risk(?:\s+level)?|level|rating|impact)\b[\s*_~`]*[:=\-\u2013\u2014]?/i;
const BLOCKING_WORD = /^(critical|high|medium)(?![A-Za-z0-9])/i;
/** The word alone in brackets, anywhere in a line: "Finding 1 (High): ...". */
const BRACKETED = /[[(]\s*(?:\*\*|__|`)?\s*(critical|high|medium)\s*(?:\*\*|__|`)?\s*[\])]/i;
/** "Severity: High" anywhere in a line. A separator must stand between the two. */
const LABELLED = /\bseverity\b[\s*_~`]*[:=|\-\u2013\u2014][\s*_~`:=|\-\u2013\u2014]*(critical|high|medium)(?![A-Za-z0-9])/i;

function takeFindings(text) {
  const lines = String(text ?? '').split(/\r?\n/);
  let start = 0;
  if (/^(?:VERDICT: |NO VERDICT )/.test(lines[0] ?? '')) {
    start = 1;
    if (/^HEAD: /.test(lines[1] ?? '')) start = 2;
  }
  while (start < lines.length && lines[start] === '') start += 1;
  return lines.slice(start).join('\n').replace(/\n+$/, '');
}

function stripMarkers(text) {
  let rest = text;
  for (let guard = 0; guard < 64; guard += 1) {
    const match = MARKER.exec(rest);
    if (!match) break;
    rest = rest.slice(match[0].length);
  }
  return rest;
}

/** True when a line, or one cell of a table row, starts with a blocking word. */
function startsBlocking(text) {
  let rest = stripMarkers(text);
  const label = LABEL.exec(rest);
  if (label) rest = stripMarkers(rest.slice(label[0].length));
  return BLOCKING_WORD.test(rest);
}

/**
 * A net under the model's own first line: a PASS whose findings name a
 * Critical, High or Medium finding is a FAIL. It reads the shape of a line,
 * in any letter case. Prose that only uses one of the words stays a PASS.
 */
function blockingSeverity(text) {
  for (const line of String(text ?? '').split(/\r\n|\r|\n/)) {
    if (BRACKETED.test(line) || LABELLED.test(line)) return true;
    if (startsBlocking(line)) return true;
    if (line.includes('|') && line.split('|').some((cell) => startsBlocking(cell))) return true;
  }
  return false;
}

export function parseModelVerdict(text, head) {
  const lines = String(text ?? '').replace(/\n+$/, '').split(/\r?\n/);
  const first = lines[0] ?? '';
  const match = VERDICT_LINE.exec(first);
  if (!match) return { ok: false, reason: 'format' };
  if (match[2] !== undefined && match[2].length === 0) {
    return { ok: false, reason: 'format' };
  }
  if ((lines[1] ?? '') !== `HEAD: ${head}`) return { ok: false, reason: 'format' };
  const findings = takeFindings(text);
  let verdict = first.startsWith('VERDICT: ') ? first : first;
  if (first === 'VERDICT: PASS' && blockingSeverity(findings)) verdict = 'VERDICT: FAIL';
  if (first === 'VERDICT: FAIL') verdict = 'VERDICT: FAIL';
  if (first.startsWith('NO VERDICT ') && match[2] !== undefined && match[2].length > 0) {
    verdict = 'NO VERDICT (model)';
  }
  return { ok: true, verdict, findings };
}

export function renderVerdict({ verdictLine, head, accountLine, findings }) {
  const headLine = HEAD_LINE.test(head ?? '') ? `HEAD: ${head}` : 'HEAD: unknown';
  const lines = [verdictLine, headLine, accountLine];
  const body = String(findings ?? '').replace(/^\n+|\n+$/g, '');
  if (body) lines.push(body);
  return `${lines.join('\n')}\n`;
}

/** A fence one backtick longer than any run in the text, so the text cannot close it. */
function fenceFor(text) {
  let longest = 0;
  for (const run of text.match(/`+/g) ?? []) longest = Math.max(longest, run.length);
  return '`'.repeat(Math.max(3, longest + 1));
}

/**
 * The comment the post job publishes. The first five lines are the runner's
 * own: the ledger reads the fifth. The model's findings follow inside one
 * fenced block, so GitHub shows them as plain text: no image is fetched, no
 * mention notifies anyone and no HTML renders.
 */
export function formatComment({ verdictLine, head, accountLine, findings }) {
  const valid = HEAD_LINE.test(head ?? '');
  const head7 = valid ? head.slice(0, 7) : 'unknown';
  const headLine = valid ? `HEAD: ${head}` : 'HEAD: unknown';
  const top = `CI review ${verdictLine} at ${head7}\n\n${verdictLine}\n${headLine}\n${accountLine}\n`;
  let body = String(findings ?? '').replace(/^\n+|\n+$/g, '');
  if (!body) return top.slice(0, COMMENT_CAP);
  const fence = fenceFor(body);
  // "\n" before the block, after the opening fence, after the text and at the end.
  const room = COMMENT_CAP - top.length - 2 * fence.length - 4;
  if (room <= 0) return top.slice(0, COMMENT_CAP);
  if (body.length > room) body = body.slice(0, room);
  return `${top}\n${fence}\n${body}\n${fence}\n`;
}
