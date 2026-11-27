import { ADMIN_FLAG_SOURCE } from 'src/common/transaction-flag-source';

/**
 * #6405 Part 2: stored flag shapes for the transactions port's contract and
 * the specs around it. A flag written by hand lives here, under `testing/`:
 * the system-flag sweep (`audit/system-flag-source-inventory.spec.ts`) reads
 * a shared `*.port.contract.ts` as production source and fails on any other
 * flag literal. The system's own flags come from `systemFlag()`.
 */
type Row = Record<string, unknown>;

/** The stored flag, for a row or a matcher: the one literal, kept here. */
export const FLAGGED = { flagged: true } as const;

/** A flag with no source: one stored before #5305 stamped the source. */
export function flagStoredBeforeTheStamp(fields: Row = {}): Row {
  return { flagged: true, ...fields };
}

/** An admin's flag, stamped with the admin's source (#5305). */
export function adminStampedFlag(fields: Row = {}): Row {
  return { flagged: true, flag_source: ADMIN_FLAG_SOURCE, ...fields };
}

/**
 * Every stored shape a flag can have, odd ones included, as
 * `transactions.flag-source.mongo.spec.ts` lists them (a long-lived database
 * can hold each). None holds a reason made only of white space beyond ASCII,
 * so on each one the server's `systemFlagMongoMatch()` and JavaScript's
 * `flagSourceOf()` agree.
 */
export const STORED_FLAG_SHAPES: readonly Row[] = [
  {},
  { flagged: false },
  { flagged: false, flag_source: 'system', flag_reason: 'x' },
  { flagged: true },
  { flagged: true, flag_source: 'admin' },
  { flagged: true, flag_source: 'admin', flag_reason: 'predates_mint' },
  { flagged: true, flag_source: 'system' },
  { flagged: true, flag_source: 'system', flag_reason: 'x' },
  { flagged: true, flag_source: 'ADMIN' },
  { flagged: true, flag_source: '' },
  { flagged: true, flag_source: null, flag_reason: 'x' },
  { flagged: true, flag_reason: 'missing_merchant_id' },
  { flagged: true, flag_reason: '' },
  { flagged: true, flag_reason: '  ' },
  { flagged: true, flag_reason: null },
  { flagged: true, flag_reason: 42 },
  { flagged: 'true', flag_source: 'system' },
  { flagged: 1, flag_reason: 'x' },
];

/**
 * The guard parity table (#6846 round 4, Open Low L2): reasons of a flag
 * stored before the stamp, each built from its code points, and whether the
 * server's `\S` finds a character in it. JavaScript's `\s` and `trim()` read
 * all six as blank, so the route's read lets each one through to the write;
 * there the server reads the last four as a machine reason and the guarded
 * write refuses them.
 */
export const GUARD_PARITY_REASONS: ReadonlyArray<{
  name: string;
  reason: string;
  serverReadsAMachineReason: boolean;
}> = [
  { name: 'blank', reason: '', serverReadsAMachineReason: false },
  {
    name: 'only spaces',
    reason: String.fromCharCode(0x20, 0x20, 0x20),
    serverReadsAMachineReason: false,
  },
  {
    name: 'only U+00A0',
    reason: String.fromCharCode(0x00a0),
    serverReadsAMachineReason: true,
  },
  {
    name: 'only U+2028',
    reason: String.fromCharCode(0x2028),
    serverReadsAMachineReason: true,
  },
  {
    name: 'only U+3000',
    reason: String.fromCharCode(0x3000),
    serverReadsAMachineReason: true,
  },
  {
    name: 'only U+FEFF',
    reason: String.fromCharCode(0xfeff),
    serverReadsAMachineReason: true,
  },
];
