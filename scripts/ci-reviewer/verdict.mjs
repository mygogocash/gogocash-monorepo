/** Parse a model verdict and render the file the post job comments. */

const SEVERITY = /^\s*(?:[-*]\s*)?(?:\*\*)?(Critical|High|Medium|Low)\b/;
export const COMMENT_CAP = 65536;

const VERDICT_LINE = /^(VERDICT: PASS|VERDICT: FAIL|NO VERDICT \((.+)\))$/;
const HEAD_LINE = /^[0-9a-f]{40}$/;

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

function blockingSeverity(text) {
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const match = SEVERITY.exec(line);
    if (!match) continue;
    if (match[1] === 'Critical' || match[1] === 'High' || match[1] === 'Medium') {
      return match[1];
    }
  }
  return null;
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

export function formatComment({ verdictText, head }) {
  const firstLine = String(verdictText ?? '').split(/\r?\n/)[0] ?? '';
  const head7 = HEAD_LINE.test(head ?? '') ? head.slice(0, 7) : 'unknown';
  let text = `CI review ${firstLine} at ${head7}\n\n${verdictText ?? ''}`;
  if (!text.endsWith('\n')) text += '\n';
  if (text.length > COMMENT_CAP) text = text.slice(0, COMMENT_CAP);
  return text;
}
