import { reservedWithdrawStatusMongoMatch } from '../withdraw/withdraw-status';
import {
  formatWalletLinkedFlagAudit,
  myCashbackFigureForLink,
  runWalletLinkedFlagAudit,
  runWalletLinkedFlagAuditCli,
} from '../../scripts/audit-wallet-linked-flag';
import type { ReadOnlyAuditDb } from '../../scripts/read-only-audit-cli';

/**
 * #1526 — the linked flag decides the admin figure. A fail-open mutant that
 * adds a balance the member is not linked to must fail the unlinked case.
 */

const MEMBER = '6a4f947670415b9562d70340';
const LINKED_ACCOUNT = 'aaaaaaaaaaaaaaaaaaaaaaaa';

describe('myCashbackFigureForLink (#1526)', () => {
  it('unlinked > given a 302.74 balance that is not linked > then the admin figure stays 0', () => {
    expect(
      myCashbackFigureForLink({
        linkedIds: [],
        balances: [{ currency: 'THB', amount: 302.74 }],
        reserved: [],
      }),
    ).toEqual({ outcome: 'unlinked' });
  });

  it('linked > given MyCashback 302.74 and no reserved withdrawal > then the headline is 302.74', () => {
    expect(
      myCashbackFigureForLink({
        linkedIds: [LINKED_ACCOUNT],
        balances: [{ currency: 'THB', amount: 302.74 }],
        reserved: [],
      }),
    ).toEqual({
      outcome: 'linked',
      availableThb: 302.74,
      headlineThb: '302.74',
    });
  });

  it('linked > given a reserved withdrawal > then it is subtracted, and a voided one is not', () => {
    expect(
      myCashbackFigureForLink({
        linkedIds: [LINKED_ACCOUNT],
        balances: [{ currency: 'THB', amount: 302.74 }],
        reserved: [
          { currency: 'THB', amountNet: 100 },
          { currency: 'THB', amountNet: 50, voided: true },
        ],
      }),
    ).toEqual({
      outcome: 'linked',
      availableThb: 202.74,
      headlineThb: '202.74',
    });
  });

  it('linked > given a non-THB balance > then the headline is refused', () => {
    expect(
      myCashbackFigureForLink({
        linkedIds: [LINKED_ACCOUNT],
        balances: [{ currency: 'USD', amount: 10 }],
        reserved: [],
      }).outcome,
    ).toBe('needs_fx');
  });

  it('linked > given a string amount > then the headline is refused', () => {
    expect(
      myCashbackFigureForLink({
        linkedIds: [LINKED_ACCOUNT],
        balances: [{ currency: 'THB', amount: '302.74' }],
        reserved: [],
      }),
    ).toEqual({ outcome: 'needs_fx', reason: 'unreadable_amount' });
  });
});

describe('runWalletLinkedFlagAuditCli (#1526)', () => {
  it('refuses a write flag and a missing member id before connecting', async () => {
    const previous = process.exitCode;
    await runWalletLinkedFlagAuditCli(['--apply']);
    expect(process.exitCode).toBe(2);
    await runWalletLinkedFlagAuditCli(['--member=not-an-id']);
    expect(process.exitCode).toBe(2);
    process.exitCode = previous;
  });
});

describe('runWalletLinkedFlagAudit (#1526)', () => {
  function fakeDb(
    rows: Record<string, Record<string, unknown>[]>,
    calls: { name: string; filter: Record<string, unknown> }[],
  ): ReadOnlyAuditDb {
    return {
      collection: (name) => ({
        find: (filter) => {
          calls.push({ name, filter });
          if (
            'email' in filter ||
            'phoneNumber' in filter ||
            'mobile' in filter
          ) {
            throw new Error('refusing a phone or email match');
          }
          const found = rows[name] ?? [];
          return Object.assign(
            (async function* () {
              yield* found;
            })(),
            { toArray: async () => found },
          );
        },
        countDocuments: async () => 0,
      }),
    };
  }

  it('unlinked member > given a funded account that is not linked > then the report is Not linked and that account is not read', async () => {
    const calls: { name: string; filter: Record<string, unknown> }[] = [];
    const db = fakeDb(
      {
        users: [{ _id: MEMBER, mycashback_linked_ids: [] }],
        usermycashbacks: [
          {
            _id: LINKED_ACCOUNT,
            balance: [{ currency: 'THB', amount: 302.74 }],
          },
        ],
      },
      calls,
    );

    const audit = await runWalletLinkedFlagAudit(db, MEMBER);

    expect(audit).toEqual({ outcome: 'unlinked', memberId: MEMBER });
    expect(calls.map((call) => call.name)).toEqual(['users']);
    expect(formatWalletLinkedFlagAudit(audit)).toContain(
      'admin_headline: Not linked',
    );
    expect(formatWalletLinkedFlagAudit(audit)).not.toContain('302.74');
  });

  it('linked member > given 302.74 THB > then the headline matches and the withdraw read keeps the void guard', async () => {
    const calls: { name: string; filter: Record<string, unknown> }[] = [];
    const db = fakeDb(
      {
        users: [{ _id: MEMBER, mycashback_linked_ids: [LINKED_ACCOUNT] }],
        usermycashbacks: [
          {
            _id: LINKED_ACCOUNT,
            balance: [{ currency: 'THB', amount: 302.74 }],
            email: 'hidden@example.com',
          },
        ],
        withdraws: [],
      },
      calls,
    );

    const audit = await runWalletLinkedFlagAudit(db, MEMBER);

    expect(audit).toEqual({
      outcome: 'linked',
      memberId: MEMBER,
      linkedAccountCount: 1,
      availableThb: 302.74,
      headlineThb: '302.74',
    });
    const withdrawCall = calls.find((call) => call.name === 'withdraws');
    expect(withdrawCall?.filter.mycashback_voided_at).toBeNull();
    expect(withdrawCall?.filter.status).toEqual(
      reservedWithdrawStatusMongoMatch(),
    );
    const userCall = calls.find((call) => call.name === 'users');
    expect(userCall?.filter).not.toHaveProperty('email');
  });
});
