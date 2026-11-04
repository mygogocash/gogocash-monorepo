import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

import {
  ADMIN_FLAG_SOURCE,
  SYSTEM_FLAG_SOURCE,
  adminNoteIsCurrent,
  flagSourceOf,
  systemFlag,
  systemFlagMongoMatch,
} from './transaction-flag-source';

/**
 * #5305: who set a transaction's flag. The system stamps its own flags; an
 * admin's Flag stamps `admin` on a row that was not flagged; a flag stored
 * before the stamp existed is read from the system's own reason.
 */
describe('transaction flag source (#5305)', () => {
  it('names the two sources as the contract does', () => {
    // Literals, not the contract's list: a renamed word must fail here.
    expect(SYSTEM_FLAG_SOURCE).toBe('system');
    expect(ADMIN_FLAG_SOURCE).toBe('admin');
  });

  it("systemFlag writes the flag, the machine reason and the system's source together", () => {
    expect(systemFlag('missing_merchant_id')).toEqual({
      flagged: true,
      flag_reason: 'missing_merchant_id',
      flag_source: 'system',
    });
  });

  it('systemFlag answers a fresh object each time, so a caller cannot change the next one', () => {
    const first = systemFlag('a');
    (first as Record<string, unknown>).flag_reason = 'changed';
    expect(systemFlag('a').flag_reason).toBe('a');
  });

  describe('flagSourceOf', () => {
    it.each([
      ['not flagged', { flagged: false, flag_source: 'system' }, null],
      ['flagged missing', { flag_source: 'admin', flag_reason: 'x' }, null],
      ['flagged as text', { flagged: 'true', flag_source: 'admin' }, null],
      ['stamped by an admin', { flagged: true, flag_source: 'admin' }, 'admin'],
      [
        "an admin's stamp beside a system reason a release kept",
        { flagged: true, flag_source: 'admin', flag_reason: 'predates_mint' },
        'admin',
      ],
      [
        'stamped by the system',
        { flagged: true, flag_source: 'system', flag_reason: 'x' },
        'system',
      ],
      [
        'stamped by the system with no reason',
        { flagged: true, flag_source: 'system' },
        'system',
      ],
      [
        'stamped with a value no writer sets',
        { flagged: true, flag_source: 'ADMIN' },
        'system',
      ],
      [
        'stored before the stamp, with a system reason',
        { flagged: true, flag_reason: 'missing_merchant_id' },
        'system',
      ],
      [
        'stored before the stamp, with a null source and a reason',
        {
          flagged: true,
          flag_source: null,
          flag_reason: 'amount_out_of_range',
        },
        'system',
      ],
      ['stored before the stamp, with no reason', { flagged: true }, 'admin'],
      [
        'stored before the stamp, with a blank reason',
        { flagged: true, flag_reason: '   ' },
        'admin',
      ],
      [
        'stored before the stamp, with a null reason',
        { flagged: true, flag_reason: null },
        'admin',
      ],
      [
        'stored before the stamp, with a reason that is not text',
        { flagged: true, flag_reason: 42 },
        'admin',
      ],
    ])('%s', (_label, row, expected) => {
      expect(flagSourceOf(row)).toBe(expected);
    });
  });

  describe('systemFlagMongoMatch, the Mongo twin of a system flag', () => {
    const ROWS: Record<string, unknown>[] = [
      {},
      { flagged: false },
      { flagged: false, flag_source: 'system', flag_reason: 'x' },
      { flagged: true },
      { flagged: true, flag_source: 'admin' },
      { flagged: true, flag_source: 'admin', flag_reason: 'predates_mint' },
      { flagged: true, flag_source: 'system' },
      { flagged: true, flag_source: 'system', flag_reason: 'x' },
      { flagged: true, flag_source: 'ADMIN' },
      { flagged: true, flag_source: null, flag_reason: 'x' },
      { flagged: true, flag_reason: 'missing_merchant_id' },
      { flagged: true, flag_reason: '' },
      { flagged: true, flag_reason: '  ' },
      { flagged: true, flag_reason: null },
      { flagged: true, flag_reason: 42 },
      { flagged: 'true', flag_source: 'system' },
    ];

    it.each(ROWS.map((row) => [JSON.stringify(row), row]))(
      'agrees with flagSourceOf on %s',
      (_label, row) => {
        expect(mongoFilterMatches(row, systemFlagMongoMatch())).toBe(
          flagSourceOf(row) === 'system',
        );
      },
    );

    it('answers a fresh filter each time, because Mongoose changes the filters it is given', () => {
      const first = systemFlagMongoMatch();
      (first as Record<string, unknown>).flagged = false;
      expect(systemFlagMongoMatch().flagged).toBe(true);
    });
  });

  describe("adminNoteIsCurrent: whether the admin's note still describes the row's flag", () => {
    it.each([
      [
        'a Flag note on a flagged row',
        { flagged: true, admin_flag_reason_flagged: true },
        true,
      ],
      [
        'a Remove flag note on a row that is not flagged',
        { flagged: false, admin_flag_reason_flagged: false },
        true,
      ],
      [
        'a Remove flag note after the system flagged the row again',
        {
          flagged: true,
          flag_source: 'system',
          flag_reason: 'missing_merchant_id',
          admin_flag_reason_flagged: false,
        },
        false,
      ],
      [
        'a Flag note after the system lifted the flag',
        {
          flagged: false,
          flag_source: 'system',
          admin_flag_reason_flagged: true,
        },
        false,
      ],
      [
        "an admin's note on a system hold the system set again",
        {
          flagged: true,
          flag_source: 'system',
          admin_flag_reason_flagged: true,
        },
        true,
      ],
      [
        'a note stored before the marker, on a row the system never stamped',
        { flagged: true },
        true,
      ],
      [
        'a cleared note stored before the marker, on a row the system never stamped',
        { flagged: false, flag_reason: 'predates_mint' },
        true,
      ],
      [
        'a note stored before the marker, after the system flagged the row',
        { flagged: true, flag_source: 'system', flag_reason: 'x' },
        false,
      ],
      [
        'a note stored before the marker, after the system flagged and lifted it',
        { flagged: false, flag_source: 'system' },
        false,
      ],
    ])('%s', (_label, row, expected) => {
      expect(adminNoteIsCurrent(row)).toBe(expected);
    });
  });
});
