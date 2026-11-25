/** Parse a model verdict and render the file the post job comments. */

export const COMMENT_CAP = 65536;

const VERDICT_LINE = /^(VERDICT: PASS|VERDICT: FAIL|NO VERDICT \((.+)\))$/;
const HEAD_LINE = /^[0-9a-f]{40}$/;
/** How the net splits the findings into lines. The line cap splits the whole answer the same way. */
const LINE_END = /\r\n|\r|\n/;
/**
 * The longest line of an answer that is read, in UTF-16 units like the
 * 100,000 of the whole answer. A longer line is refused before any expression
 * reads it, because the time of an expression can grow faster than the length
 * of the line it reads. One finding needs far less.
 */
const LINE_CAP = 2000;
const NEWLINE = 10;

/**
 * What may stand in front of a severity word. In order: a GitHub alert such as
 * [!WARNING], a checked task mark ("[x]"), an HTML tag, any run of characters
 * that are neither letters nor digits (space, bullet, emphasis, bracket,
 * quote, table bar, arrow, emoji), a dotted list number ("1.1"), a list number
 * with its mark ("1." "2)"), a bare list number before a dash ("1 - High"), a
 * bare list number before the word and a colon ("1 High: x"), and a list
 * letter or roman numeral with its mark ("a)" "ii.").
 *
 * A bare number counts only in those two shapes, and only from 1 up: a list
 * starts at 1. "3 high-priority tests", "0 Critical, 0 High" and
 * "0 High: none" are counts, not findings.
 */
const LEAD = /^(?:\[![A-Za-z]{1,16}\]|\[x\](?=\s)|<\/?[A-Za-z][^>]{0,40}>|(?:(?!\[x\]\s)[^\p{L}\p{N}])+|\d{1,3}(?:\.\d{1,3}){1,3}(?=\s)|\d{1,3}(?:\.\d{1,3}){0,3}[.):](?=\s)|[1-9]\d{0,2}(?=\s+[-\u2013\u2014]\s)|[1-9]\d{0,2}(?=\s+(?:\*\*|__|`)?(?:critical|high|medium)(?:\*\*|__|`)?\s*:)|(?:[A-Za-z]|[ivxlcdm]{1,6})[.)](?=\s))/iu;
/**
 * A label in front of the word: "Severity:", "Risk level -", "Finding 2 -",
 * "Issue #3:", or a short id such as "H1" or "F-2".
 */
const LABEL = /^(?:severity(?:\s+level)?|sev|priority|risk(?:\s+level)?|level|rating|impact|finding|issue|[A-Za-z]{1,2}-?\d{1,3})(?![\p{L}])(?:\s*#?\d{1,3}(?![\p{L}\p{N}]))?/iu;
const BLOCKING_WORD = /^(critical|high|medium)(?![\p{L}\p{N}])/iu;
/**
 * The word alone in brackets, anywhere in a line: "Finding 1 (High): ...".
 * The blank space on each side of an emphasis mark is read once. With a run
 * of blank space before an optional mark and another after it, the time of a
 * line with no closing bracket grew with the cube of its length.
 */
const BRACKETED = /[[(]\s*(?:(?:\*\*|__|`)\s*)?(critical|high|medium)\s*(?:(?:\*\*|__|`)\s*)?[\])]/i;
/** "Severity: High" anywhere in a line. A separator must stand between the two. */
const LABELLED = /\bseverity(?:\s+level)?\b[\s*_~`]*[:=|\-\u2013\u2014][\s*_~`:=|\-\u2013\u2014]*(critical|high|medium)(?![A-Za-z0-9])/i;
/**
 * The word as the last thing on a line, after a colon, a bar, or a dash that
 * follows a space: "The guard is missing - High". A hyphen inside a word, as
 * in "medium-high", is not such a dash.
 */
const TRAILING = /(?:(?<=\s)[-\u2013\u2014]|[:|])\s*(?:\*\*|__|`)?(critical|high|medium)(?:\*\*|__|`)?[\s.!)*_`]*$/i;

/**
 * The text without the run of "\n" at its end. A loop and not /\n+$/: that
 * expression takes time in the square of a run of "\n" that stops before the
 * end of the text.
 */
function trimEndNewlines(text) {
  let end = text.length;
  while (end > 0 && text.charCodeAt(end - 1) === NEWLINE) end -= 1;
  return text.slice(0, end);
}

/** The text without the runs of "\n" at its start and at its end: /^\n+|\n+$/g, read in one pass. */
function trimNewlines(text) {
  let start = 0;
  while (start < text.length && text.charCodeAt(start) === NEWLINE) start += 1;
  return trimEndNewlines(text.slice(start));
}

function takeFindings(text) {
  const lines = String(text ?? '').split(/\r?\n/);
  let start = 0;
  if (/^(?:VERDICT: |NO VERDICT )/.test(lines[0] ?? '')) {
    start = 1;
    if (/^HEAD: /.test(lines[1] ?? '')) start = 2;
  }
  while (start < lines.length && lines[start] === '') start += 1;
  return trimEndNewlines(lines.slice(start).join('\n'));
}

function stripLead(text) {
  let rest = text;
  for (let guard = 0; guard < 64; guard += 1) {
    const match = LEAD.exec(rest);
    if (!match) break;
    rest = rest.slice(match[0].length);
  }
  return rest;
}

/** True when a line, or one cell of a table row, starts with a blocking word. */
function startsBlocking(text) {
  let rest = stripLead(text);
  // Up to three labels in a row: "Finding 1 - Severity: High".
  for (let labels = 0; labels < 3; labels += 1) {
    const label = LABEL.exec(rest);
    if (!label) break;
    rest = stripLead(rest.slice(label[0].length));
  }
  return BLOCKING_WORD.test(rest);
}

/**
 * A net under the model's own first line: a PASS whose findings name a
 * Critical, High or Medium finding is a FAIL. It reads the shape of a line,
 * in any letter case. Prose that only uses one of the words stays a PASS.
 * It is a net and not a parser: text built to slip through it can.
 */
function blockingSeverity(text) {
  for (const line of String(text ?? '').split(LINE_END)) {
    if (BRACKETED.test(line) || LABELLED.test(line) || TRAILING.test(line)) return true;
    if (startsBlocking(line)) return true;
    if (line.includes('|') && line.split('|').some((cell) => startsBlocking(cell))) return true;
  }
  return false;
}

export function parseModelVerdict(text, head) {
  const answer = String(text ?? '');
  // Before any expression reads the answer: one line over the cap makes it a format error.
  if (answer.split(LINE_END).some((line) => line.length > LINE_CAP)) return { ok: false, reason: 'format' };
  const lines = trimEndNewlines(answer).split(/\r?\n/);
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
  const body = trimNewlines(String(findings ?? ''));
  if (body) lines.push(body);
  return `${lines.join('\n')}\n`;
}

/** The longest run of backticks a comment keeps as written. A nested fence uses four or five. */
const TICK_RUN_CAP = 64;
const LONG_TICK_RUN = new RegExp('`{' + (TICK_RUN_CAP + 1) + ',}', 'g');

/**
 * A longer run is cut to the cap. The fence is sized from the text after this,
 * so it is at most one backtick longer than the cap and backticks cannot push
 * the findings out of the comment.
 */
function shortenTickRuns(text) {
  return text.replace(LONG_TICK_RUN, '`'.repeat(TICK_RUN_CAP));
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
 * mention notifies anyone and no HTML renders. A run of more than 64 backticks
 * is cut to 64 first. The verdict file keeps the findings as written.
 */
export function formatComment({ verdictLine, head, accountLine, findings }) {
  const valid = HEAD_LINE.test(head ?? '');
  const head7 = valid ? head.slice(0, 7) : 'unknown';
  const headLine = valid ? `HEAD: ${head}` : 'HEAD: unknown';
  const top = `CI review ${verdictLine} at ${head7}\n\n${verdictLine}\n${headLine}\n${accountLine}\n`;
  let body = shortenTickRuns(trimNewlines(String(findings ?? '')));
  if (!body) return top.slice(0, COMMENT_CAP);
  const fence = fenceFor(body);
  // "\n" before the block, after the opening fence, after the text and at the end.
  const room = COMMENT_CAP - top.length - 2 * fence.length - 4;
  if (room <= 0) return top.slice(0, COMMENT_CAP);
  if (body.length > room) body = body.slice(0, room);
  return `${top}\n${fence}\n${body}\n${fence}\n`;
}
