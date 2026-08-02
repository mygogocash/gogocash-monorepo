/**
 * Parsing for the legacy MyCashback companion adjudication sheet (#810).
 *
 * Lives in `src/` rather than beside the script that uses it because the api
 * unit-test gate runs with `rootDir: "src"` — a spec under `scripts/` is never
 * collected, so the rules below would have shipped untested.
 */

type Decision = 'void' | 'keep';

/** Parsed from the sheet: the id fragment the audit printed, and the call. */
export type ParsedDecision = {
  idTail: string;
  decision: Decision;
  note: string;
};

export type ParseOutcome = {
  decisions: ParsedDecision[];
  /** Rows whose decision cell was blank — reported, never assumed either way. */
  skipped: string[];
  /** Rows whose decision cell held something other than void/keep. */
  invalid: { idTail: string; value: string }[];
};

/**
 * Minimal CSV row splitter honouring double-quoted cells, which the audit emits
 * for any value containing a comma (operator notes typically do).
 */
export function splitCsvRow(line: string): string[] {
  const cells: string[] = [];
  let current = '';
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (quoted) {
      if (char === '"') {
        if (line[index + 1] === '"') {
          current += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        current += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === ',') {
      cells.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  cells.push(current);
  return cells;
}

export function parseDecisionSheet(csv: string): ParseOutcome {
  const lines = csv.split(/\r?\n/).filter((line) => line.trim().length > 0);
  if (lines.length === 0) {
    throw new Error('Decision file is empty.');
  }
  const header = splitCsvRow(lines[0]).map((cell) => cell.trim());
  const idColumn = header.indexOf('withdraw_id_tail');
  const decisionColumn = header.indexOf('DECISION_void_or_keep');
  const noteColumn = header.indexOf('operator_note');
  if (idColumn < 0 || decisionColumn < 0) {
    throw new Error(
      'Decision file must keep the audit sheet’s `withdraw_id_tail` and ' +
        '`DECISION_void_or_keep` columns.',
    );
  }

  const byTail = new Map<string, ParsedDecision>();
  const skipped: string[] = [];
  const invalid: { idTail: string; value: string }[] = [];

  for (const line of lines.slice(1)) {
    const cells = splitCsvRow(line);
    const idTail = (cells[idColumn] ?? '').trim();
    if (!idTail) continue;
    const raw = (cells[decisionColumn] ?? '').trim();
    const note = noteColumn >= 0 ? (cells[noteColumn] ?? '').trim() : '';
    if (!raw) {
      if (!byTail.has(idTail) && !skipped.includes(idTail))
        skipped.push(idTail);
      continue;
    }
    const normalized = raw.toLowerCase();
    if (normalized !== 'void' && normalized !== 'keep') {
      invalid.push({ idTail, value: raw });
      continue;
    }
    // The sheet prints one line per account, so a multi-account withdraw appears
    // several times. Contradictory calls on the same withdraw are a hard error
    // rather than a last-writer-wins guess.
    const existing = byTail.get(idTail);
    if (existing && existing.decision !== normalized) {
      throw new Error(
        `Withdraw ${idTail} has conflicting decisions ("${existing.decision}" and "${normalized}"). Resolve the sheet first.`,
      );
    }
    byTail.set(idTail, {
      idTail,
      decision: normalized,
      note: note || existing?.note || '',
    });
  }

  return { decisions: [...byTail.values()], skipped, invalid };
}
