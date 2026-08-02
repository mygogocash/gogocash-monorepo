import {
  parseDecisionSheet,
  splitCsvRow,
} from './legacy-mycashback-companion-decisions';

const HEADER =
  'withdraw_id_tail,created,status,settles,debit,currency,user_id_tail,' +
  'user_phone,user_verified_phone,user_email,user_linked_count,mcb_account_tail,' +
  'mcb_account_found,mcb_phone,mcb_email,mcb_current_balance,DECISION_void_or_keep,operator_note';

const row = (tail: string, decision: string, note = '') =>
  `${tail},2026-02-01,approved,true,100,THB,u1,,,,0,acct,true,,,,${decision},${note}`;

describe('splitCsvRow', () => {
  it('keeps a quoted operator note containing commas in one cell', () => {
    const cells = splitCsvRow('a,b,"note, with commas",d');
    expect(cells).toEqual(['a', 'b', 'note, with commas', 'd']);
  });

  it('unescapes doubled quotes', () => {
    expect(splitCsvRow('a,"he said ""void""",c')).toEqual([
      'a',
      'he said "void"',
      'c',
    ]);
  });

  it('preserves empty trailing cells, which is where the decision lives', () => {
    expect(splitCsvRow('a,b,,')).toEqual(['a', 'b', '', '']);
  });
});

describe('parseDecisionSheet', () => {
  it('reads void and keep case-insensitively', () => {
    const outcome = parseDecisionSheet(
      [HEADER, row('aaaa1111', 'void'), row('bbbb2222', 'KEEP')].join('\n'),
    );
    expect(outcome.decisions).toEqual([
      { idTail: 'aaaa1111', decision: 'void', note: '' },
      { idTail: 'bbbb2222', decision: 'keep', note: '' },
    ]);
  });

  it('tolerates a decision cell with surrounding whitespace', () => {
    const outcome = parseDecisionSheet(
      [HEADER, row('aaaa1111', '  Void ')].join('\n'),
    );
    expect(outcome.decisions).toEqual([
      { idTail: 'aaaa1111', decision: 'void', note: '' },
    ]);
  });

  it('collapses the repeated lines of a multi-account withdraw into one decision', () => {
    // The audit sheet prints one line per stamped account, so an 11-of-36
    // multi-account row appears 2-3 times. Counting it twice would double the
    // reported THB.
    const outcome = parseDecisionSheet(
      [HEADER, row('cccc3333', 'void'), row('cccc3333', 'void')].join('\n'),
    );
    expect(outcome.decisions).toHaveLength(1);
  });

  it('refuses contradictory decisions on one withdraw rather than picking one', () => {
    expect(() =>
      parseDecisionSheet(
        [HEADER, row('dddd4444', 'void'), row('dddd4444', 'keep')].join('\n'),
      ),
    ).toThrow(/conflicting decisions/i);
  });

  it('reports blank decisions as skipped instead of assuming either way', () => {
    const outcome = parseDecisionSheet(
      [HEADER, row('eeee5555', ''), row('ffff6666', 'void')].join('\n'),
    );
    expect(outcome.skipped).toEqual(['eeee5555']);
    expect(outcome.decisions.map((d) => d.idTail)).toEqual(['ffff6666']);
  });

  it('collects unrecognised decisions so the run can refuse', () => {
    const outcome = parseDecisionSheet(
      [HEADER, row('gggg7777', 'maybe')].join('\n'),
    );
    expect(outcome.invalid).toEqual([{ idTail: 'gggg7777', value: 'maybe' }]);
    expect(outcome.decisions).toEqual([]);
  });

  it('carries the operator note through', () => {
    const outcome = parseDecisionSheet(
      [HEADER, row('hhhh8888', 'void', 'phantom debit')].join('\n'),
    );
    expect(outcome.decisions[0].note).toBe('phantom debit');
  });

  it('rejects a sheet missing the columns it depends on', () => {
    expect(() => parseDecisionSheet('a,b,c\n1,2,3')).toThrow(
      /withdraw_id_tail/,
    );
  });

  it('rejects an empty file', () => {
    expect(() => parseDecisionSheet('   ')).toThrow(/empty/i);
  });

  it('tolerates CRLF, which a spreadsheet export produces', () => {
    const outcome = parseDecisionSheet(
      [HEADER, row('iiii9999', 'void')].join('\r\n'),
    );
    expect(outcome.decisions).toHaveLength(1);
  });
});
