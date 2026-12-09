import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { EmailOtpPort } from './email-otp.port';

/**
 * #6399 Part 5: what every `EmailOtpPort` adapter keeps. The MongoDB leg
 * (`email-otp.port.contract.mongo.spec.ts`) is the authority; the fake leg
 * runs the same cases in CI. Every miss case seeds the row a dropped or
 * widened predicate would let through, and checks that nothing was written.
 */
export type EmailOtpSeed = Record<string, unknown> & { _id: Types.ObjectId };

export type EmailOtpContractHarness = {
  port(): EmailOtpPort;
  /** A port whose every read and write the store refuses. */
  brokenPort(): EmailOtpPort;
  reset(): Promise<void>;
  seed(rows: readonly EmailOtpSeed[]): Promise<void>;
  /** Stored rows by ascending id, without store timestamps or `__v`. */
  stored(): Promise<Record<string, unknown>[]>;
  /** Matcher for store errors; defaults to `{ name: 'MongoServerError' }`. */
  readonly storeErrorMatch?: Record<string, unknown>;
  /**
   * False on PostgreSQL, where `0049` marks `expires_at`, `attempts`,
   * `failed_total`, and `verified` `NOT NULL`.
   */
  readonly supportsMissingRequiredFields?: boolean;
};

const NOW = new Date('2099-01-01T00:00:00.000Z');
const MINUTE = 60_000;
const at = (offset: number) => new Date(NOW.getTime() + offset);
const ADDRESS = 'member-address-fixture';
const OTHER_ADDRESS = 'other-address-fixture';
const CASED_ADDRESS = 'MEMBER-ADDRESS-FIXTURE';
const TARGET = new Types.ObjectId('639905a00000000000000020');
const LOWER = new Types.ObjectId('639905a00000000000000010');
const HIGHER = new Types.ObjectId('639905a00000000000000030');
const MISSING = new Types.ObjectId('639905a00000000000000040');

/** A pending row; `undefined` in `fields` leaves that field out. */
function row(fields: Record<string, unknown> = {}): EmailOtpSeed {
  const all: Record<string, unknown> = {
    _id: TARGET,
    email: ADDRESS,
    otpHash: 'hash-fixture',
    expiresAt: at(5 * MINUTE),
    attempts: 0,
    failedTotal: 0,
    lockedUntil: null,
    verified: false,
    ...fields,
  };
  for (const key of Object.keys(all)) {
    if (all[key] === undefined) delete all[key];
  }
  return all as EmailOtpSeed;
}

/** Rows another address owns; a widened filter would match one of them. */
const DECOYS = [
  row({ _id: LOWER, email: OTHER_ADDRESS, attempts: 1, failedTotal: 2 }),
  row({ _id: HIGHER, email: CASED_ADDRESS, attempts: 1, failedTotal: 2 }),
];

const STORE_FIELDS = ['createdAt', 'updatedAt', '__v'];
/** The port's own fields of an answer; the store may add its timestamps. */
function portFields(answer: unknown): Record<string, unknown> | null {
  if (answer === null) return null;
  expectPlainRow(answer);
  return Object.fromEntries(
    Object.entries(answer as Record<string, unknown>).filter(
      ([key]) => !STORE_FIELDS.includes(key),
    ),
  );
}

export function describeEmailOtpPortContract(
  name: string,
  harness: EmailOtpContractHarness,
): void {
  describe(`EmailOtpPort (${name})`, () => {
    const seed = async (...rows: EmailOtpSeed[]) => {
      await harness.seed([DECOYS[0], ...rows, DECOYS[1]]);
    };
    const unchanged = async (...rows: EmailOtpSeed[]) => {
      expect(await harness.stored()).toStrictEqual([
        DECOYS[0],
        ...rows,
        DECOYS[1],
      ]);
    };

    beforeEach(async () => {
      await harness.reset();
    });

    describe('findByEmail', () => {
      it('answers the address row whatever its state', async () => {
        const spent = row({
          verified: true,
          expiresAt: at(-MINUTE),
          lockedUntil: at(30 * MINUTE),
          failedTotal: 15,
        });
        await seed(spent);
        const answer = await harness.port().findByEmail(ADDRESS);
        expect(portFields(answer)).toStrictEqual(spent);
      });

      if (harness.supportsMissingRequiredFields !== false) {
        it('answers the schema defaults for the fields the row lacks', async () => {
          const bare = row({
            attempts: undefined,
            failedTotal: undefined,
            lockedUntil: undefined,
            verified: undefined,
          });
          await seed(bare);
          const answer = await harness.port().findByEmail(ADDRESS);
          expect(portFields(answer)).toStrictEqual(row());
          await unchanged(bare);
        });
      }

      it('answers null for an address with no row, matching case exactly', async () => {
        await seed();
        expect(await harness.port().findByEmail(ADDRESS)).toBeNull();
        expect(
          await harness.port().findByEmail('member-address-fixture '),
        ).toBeNull();
        await unchanged();
      });
    });

    describe('findPending', () => {
      it('answers the unverified row that expires after now', async () => {
        const pending = row({ expiresAt: at(1), attempts: 3 });
        await seed(pending);
        const answer = await harness.port().findPending(ADDRESS, NOW);
        expect(portFields(answer)).toStrictEqual(pending);
      });

      it.each([
        ['verified', { verified: true }],
        ['expiring at now', { expiresAt: NOW }],
        ['expired', { expiresAt: at(-1) }],
        ...(harness.supportsMissingRequiredFields === false
          ? []
          : [
              ['without an expiry', { expiresAt: undefined }] as const,
              ['without a verified state', { verified: undefined }] as const,
              ['with a null verified state', { verified: null }] as const,
            ]),
        ['of another address', { email: 'member-address-fixture-2' }],
      ] as const)('answers null for a row %s', async (_, fields) => {
        const stored = row(fields);
        await seed(stored);
        expect(await harness.port().findPending(ADDRESS, NOW)).toBeNull();
        await unchanged(stored);
      });
    });

    describe('replaceCode', () => {
      const code = {
        email: ADDRESS,
        otpHash: 'hash-new',
        expiresAt: at(5 * MINUTE),
      };

      it.each([false, true])(
        'creates the row of a new address with a clean budget (clearLock=%s)',
        async (clearLock) => {
          await seed();
          const answer = await harness
            .port()
            .replaceCode({ ...code, clearLock });
          const created = {
            _id: expect.any(Types.ObjectId),
            ...code,
            attempts: 0,
            failedTotal: 0,
            lockedUntil: null,
            verified: false,
          };
          expect(portFields(answer)).toStrictEqual(created);
          const rows = await harness.stored();
          expect(rows).toHaveLength(3);
          expect(rows).toContainEqual(DECOYS[0]);
          expect(rows).toContainEqual(DECOYS[1]);
          expect(rows).toContainEqual({
            ...created,
            _id: (answer as { _id: Types.ObjectId })._id,
          });
        },
      );

      it('replaces the code and resets the guesses, keeping the running total and lock', async () => {
        const before = row({
          attempts: 5,
          verified: true,
          failedTotal: 7,
          lockedUntil: at(-MINUTE),
          expiresAt: at(-MINUTE),
        });
        await seed(before);
        const answer = await harness
          .port()
          .replaceCode({ ...code, clearLock: false });
        const after = { ...before, ...code, attempts: 0, verified: false };
        expect(portFields(answer)).toStrictEqual(after);
        await unchanged(after);
      });

      it('clears the running total and the lock when asked', async () => {
        const before = row({
          attempts: 5,
          failedTotal: 15,
          lockedUntil: at(-MINUTE),
        });
        await seed(before);
        const answer = await harness
          .port()
          .replaceCode({ ...code, clearLock: true });
        const after = {
          ...before,
          ...code,
          attempts: 0,
          failedTotal: 0,
          lockedUntil: null,
          verified: false,
        };
        expect(portFields(answer)).toStrictEqual(after);
        await unchanged(after);
      });
    });

    describe('reserveGuess', () => {
      it('adds one guess to the pending row and answers it after', async () => {
        await seed(row({ attempts: 2 }));
        const answer = await harness.port().reserveGuess(ADDRESS, NOW, 5);
        expect(portFields(answer)).toStrictEqual(row({ attempts: 3 }));
        await unchanged(row({ attempts: 3 }));
      });

      it.each([
        ['at the attempt limit', { attempts: 5 }],
        ['verified', { verified: true }],
        ['expiring at now', { expiresAt: NOW }],
        ...(harness.supportsMissingRequiredFields === false
          ? []
          : [
              ['without an expiry', { expiresAt: undefined }] as const,
              [
                'without a stored attempt count',
                { attempts: undefined },
              ] as const,
              ['without a verified state', { verified: undefined }] as const,
              ['with a null verified state', { verified: null }] as const,
            ]),
        ['of another address', { email: 'member-address-fixture-2' }],
      ] as const)('writes nothing to a row %s', async (_, fields) => {
        const stored = row(fields);
        await seed(stored);
        expect(await harness.port().reserveGuess(ADDRESS, NOW, 5)).toBeNull();
        await unchanged(stored);
      });

      it('reserves against the limit it is given', async () => {
        await seed(row({ attempts: 2 }));
        expect(await harness.port().reserveGuess(ADDRESS, NOW, 2)).toBeNull();
        await unchanged(row({ attempts: 2 }));
        const answer = await harness.port().reserveGuess(ADDRESS, NOW, 3);
        expect(portFields(answer)).toStrictEqual(row({ attempts: 3 }));
        await unchanged(row({ attempts: 3 }));
      });

      it('reserves no more than the limit under concurrent calls', async () => {
        await seed(row());
        const answers = await Promise.all(
          Array.from({ length: 12 }, () =>
            harness.port().reserveGuess(ADDRESS, NOW, 5),
          ),
        );
        const reserved = answers
          .filter((answer) => answer !== null)
          .map((answer) => answer.attempts)
          .sort();
        expect(reserved).toStrictEqual([1, 2, 3, 4, 5]);
        await unchanged(row({ attempts: 5 }));
      });
    });

    describe('countFailure', () => {
      it('adds one to the running total of that row and answers it after', async () => {
        await seed(row({ failedTotal: 4, attempts: 2 }));
        const answer = await harness.port().countFailure(TARGET);
        const after = row({ failedTotal: 5, attempts: 2 });
        expect(portFields(answer)).toStrictEqual(after);
        await unchanged(after);
      });

      if (harness.supportsMissingRequiredFields !== false) {
        it('counts from one on a row without a running total', async () => {
          await seed(row({ failedTotal: undefined }));
          const answer = await harness.port().countFailure(TARGET);
          expect(portFields(answer)).toStrictEqual(row({ failedTotal: 1 }));
          await unchanged(row({ failedTotal: 1 }));
        });
      }

      it('answers null and writes nothing for an unknown id', async () => {
        await seed(row());
        expect(await harness.port().countFailure(MISSING)).toBeNull();
        await unchanged(row());
      });
    });

    describe('writes by id', () => {
      const before = row({ attempts: 3, failedTotal: 9, lockedUntil: null });
      const lock = {
        lockedUntil: at(30 * MINUTE),
        expiresAt: at(30 * MINUTE),
        attempts: 5,
      };
      const cases = [
        [
          'lockAddress',
          (port: EmailOtpPort, id: string) => port.lockAddress(id, lock),
          { ...before, ...lock },
        ],
        [
          'acceptCode',
          (port: EmailOtpPort, id: string) => port.acceptCode(id),
          { ...before, verified: true, failedTotal: 0, lockedUntil: null },
        ],
        [
          'setAttempts',
          (port: EmailOtpPort, id: string) => port.setAttempts(id, 4),
          { ...before, attempts: 4 },
        ],
        [
          'setVerified',
          (port: EmailOtpPort, id: string) => port.setVerified(id),
          { ...before, verified: true },
        ],
      ] as const;

      it.each(cases)(
        '%s writes only its fields of that row',
        async (_, write, after) => {
          const locked = { ...before, lockedUntil: at(MINUTE) };
          const seeded = _ === 'acceptCode' ? locked : before;
          await seed(seeded);
          expect(
            await write(harness.port(), TARGET.toHexString()),
          ).toBeUndefined();
          await unchanged(after);
        },
      );

      it.each(cases)(
        '%s writes nothing for an unknown id',
        async (_, write) => {
          await seed(before);
          await write(harness.port(), MISSING.toHexString());
          await unchanged(before);
        },
      );
    });

    describe('store failures', () => {
      const calls: Array<[string, (port: EmailOtpPort) => Promise<unknown>]> = [
        ['findByEmail', (port) => port.findByEmail(ADDRESS)],
        ['findPending', (port) => port.findPending(ADDRESS, NOW)],
        [
          'replaceCode',
          (port) =>
            port.replaceCode({
              email: ADDRESS,
              otpHash: 'hash-new',
              expiresAt: at(MINUTE),
              clearLock: false,
            }),
        ],
        ['reserveGuess', (port) => port.reserveGuess(ADDRESS, NOW, 5)],
        ['countFailure', (port) => port.countFailure(TARGET)],
        [
          'lockAddress',
          (port) =>
            port.lockAddress(TARGET.toHexString(), {
              lockedUntil: at(MINUTE),
              expiresAt: at(MINUTE),
              attempts: 5,
            }),
        ],
        ['acceptCode', (port) => port.acceptCode(TARGET.toHexString())],
        ['setAttempts', (port) => port.setAttempts(TARGET.toHexString(), 1)],
        ['setVerified', (port) => port.setVerified(TARGET.toHexString())],
      ];

      it.each(calls)('%s propagates the store error', async (_, call) => {
        await expect(call(harness.brokenPort())).rejects.toMatchObject(
          harness.storeErrorMatch ?? { name: 'MongoServerError' },
        );
      });
    });
  });
}
