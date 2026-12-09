import { Types } from 'mongoose';

import type { ClosedBetaInvitePort } from './closed-beta-invite.port';

/**
 * The contract every `ClosedBetaInvitePort` adapter keeps (#6402 Part 8). An
 * in-memory model runs it in CI (`closed-beta-invite.port.contract.fake.spec.ts`);
 * a real replica set runs it with `npm run test:mongo`
 * (`closed-beta-invite.port.contract.mongo.spec.ts`). Data is synthetic.
 *
 * The read has one clause, the email, and each part of its match has a decoy
 * that only that part leaves out: the start of the address, its end, the case
 * that is ignored, and each character that must match itself. The store that
 * is down rejects.
 */
type Row = Record<string, unknown>;

export interface ClosedBetaInviteContractHarness {
  /** A port over the members the suite empties before each test. */
  port(): ClosedBetaInvitePort;
  /** Empties the members. */
  reset(): Promise<void>;
  /** Writes members exactly as given, outside the port. */
  storeMembers(...rows: Row[]): Promise<void>;
  /** A port whose read fails, as a database that is down. */
  brokenPort(): ClosedBetaInvitePort;
  /** False when `users.id` enforces 24-hex ObjectIds (`0005_core_users.sql`). */
  readonly supportsLegacyTextId?: boolean;
}

/** A fixed 24-hex id: `64028c`, then the member number. */
const hexOf = (n: number): string =>
  `64028c02${n.toString(16).padStart(16, '0')}`;

const member = (n: number, email: string): Row => ({
  _id: new Types.ObjectId(hexOf(n)),
  id_firebase: `synthetic-firebase-closed-beta-contract-${n}`,
  email,
  market: 'TH',
});

export function describeClosedBetaInvitePortContract(
  name: string,
  harness: () => ClosedBetaInviteContractHarness,
): void {
  describe(`ClosedBetaInvitePort contract: ${name}`, () => {
    let h: ClosedBetaInviteContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('answers the id of the member whose email is the address, as 24 lower-case hex characters', async () => {
      await h.storeMembers(
        member(1, 'first.member@example.invalid'),
        member(2, 'second.member@example.invalid'),
      );
      await expect(
        h.port().findMemberIdByEmail('second.member@example.invalid'),
      ).resolves.toBe(hexOf(2));
    });

    it('answers null when no member has the address', async () => {
      await h.storeMembers(member(1, 'first.member@example.invalid'));
      await expect(
        h.port().findMemberIdByEmail('nobody.member@example.invalid'),
      ).resolves.toBeNull();
    });

    it('ignores case on both sides', async () => {
      await h.storeMembers(member(1, 'Mixed.Case@Example.invalid'));
      await expect(
        h.port().findMemberIdByEmail('mixed.case@example.invalid'),
      ).resolves.toBe(hexOf(1));
      await expect(
        h.port().findMemberIdByEmail('MIXED.CASE@EXAMPLE.INVALID'),
      ).resolves.toBe(hexOf(1));
    });

    it('does not find the address held after the start of a longer one', async () => {
      await h.storeMembers(member(1, 'x.start.member@example.invalid'));
      await expect(
        h.port().findMemberIdByEmail('start.member@example.invalid'),
      ).resolves.toBeNull();
    });

    it('does not find the address held before the end of a longer one', async () => {
      await h.storeMembers(member(1, 'end.member@example.invalid.invalid'));
      await expect(
        h.port().findMemberIdByEmail('end.member@example.invalid'),
      ).resolves.toBeNull();
    });

    it('matches a plus and the dots as themselves, never as a pattern', async () => {
      await h.storeMembers(
        member(1, 'plus+tag.member@example.invalid'),
        member(2, 'plusstagxmember@example.invalid'),
      );
      await expect(
        h.port().findMemberIdByEmail('plus+tag.member@example.invalid'),
      ).resolves.toBe(hexOf(1));
      await h.reset();
      await h.storeMembers(member(2, 'plusstagxmember@example.invalid'));
      await expect(
        h.port().findMemberIdByEmail('plus+tag.member@example.invalid'),
      ).resolves.toBeNull();
    });

    it('matches every other pattern character an address may hold as itself', async () => {
      // Read as a pattern, `^` after `a`, the `|` and the brackets would make
      // this address miss itself.
      const address = 'a^b$c{1}|d?e*f(g)[h]\\i@example.invalid';
      await h.storeMembers(member(1, address));
      await expect(h.port().findMemberIdByEmail(address)).resolves.toBe(
        hexOf(1),
      );
    });

    it('answers a member id stored as text as that text', async () => {
      if (h.supportsLegacyTextId === false) return;
      await h.storeMembers({
        ...member(1, 'legacy.member@example.invalid'),
        _id: 'synthetic-legacy-id',
      });
      await expect(
        h.port().findMemberIdByEmail('legacy.member@example.invalid'),
      ).resolves.toBe('synthetic-legacy-id');
    });

    it('rejects when the store is down, instead of answering null', async () => {
      await expect(
        h.brokenPort().findMemberIdByEmail('first.member@example.invalid'),
      ).rejects.toBeDefined();
    });
  });
}
