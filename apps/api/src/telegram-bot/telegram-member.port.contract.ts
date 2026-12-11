import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type {
  TelegramLoginMember,
  TelegramMemberPort,
} from './telegram-member.port';

/**
 * #6399 Part 10: what every `TelegramMemberPort` adapter keeps. The MongoDB
 * leg (`telegram-member.port.contract.mongo.spec.ts`) is the authority; the
 * fake leg runs the same cases in CI over the shipped adapter.
 *
 * One seed stores its `email` as the number 12345, so a read that stops going
 * through the schema (lean) answers a number where the bot got text. Each
 * answer also carries a stored field the bot does not read and a schema
 * default the row does not store, so a narrowed projection fails too.
 */
export type TelegramMemberSeed = Record<string, unknown> & {
  _id: Types.ObjectId;
};

export type TelegramMemberContractHarness = {
  port(): TelegramMemberPort;
  /** A port whose every read the store refuses. */
  brokenPort(): TelegramMemberPort;
  reset(): Promise<void>;
  seed(rows: readonly TelegramMemberSeed[]): Promise<void>;
  /** Expected error shape thrown by `brokenPort()`. Defaults to `{ name: 'MongoServerError' }`. */
  readonly brokenErrorMatch?: Record<string, unknown>;
};

const id = (n: number) =>
  new Types.ObjectId(`639910c0${n.toString(16).padStart(16, '0')}`);

const MEMBER = id(1);
const CAST = id(2);
const DECOY = id(3);

const SEEDS: TelegramMemberSeed[] = [
  {
    _id: MEMBER,
    email: 'tg@example.com',
    mobile: '+66800000201',
    username: 'tg-member',
    id_firebase: 'telegram_201',
  },
  {
    _id: CAST,
    email: 12345,
    mobile: '+66800000202',
    username: 'tg-cast',
    id_firebase: 'telegram_202',
  },
  // Holds the member's texts in fields the read never asks.
  {
    _id: DECOY,
    email: 'decoy@example.com',
    mobile: '+66800000203',
    username: 'tg@example.com',
    address: '+66800000201',
    id_firebase: 'telegram_203',
  },
];

/** The fields the bot reads, a stored field it does not, and a default. */
function seen(row: TelegramLoginMember | null): Record<string, unknown> | null {
  if (row === null) return null;
  expectPlainRow(row);
  return {
    _id: row._id,
    email: row.email,
    mobile: row.mobile,
    username: row.username,
    address: row.address,
  };
}

export function describeTelegramMemberPortContract(
  name: string,
  harness: TelegramMemberContractHarness,
): void {
  describe(`TelegramMemberPort contract (${name})`, () => {
    beforeEach(async () => {
      await harness.reset();
      await harness.seed(SEEDS);
    });

    it('answers the member by email, read through the schema', async () => {
      expect(
        seen(
          await harness.port().findMemberForLogin({ email: 'tg@example.com' }),
        ),
      ).toStrictEqual({
        _id: MEMBER,
        email: 'tg@example.com',
        mobile: '+66800000201',
        username: 'tg-member',
        address: '',
      });
    });

    it('answers the member by mobile, read through the schema', async () => {
      expect(
        seen(
          await harness.port().findMemberForLogin({ mobile: '+66800000201' }),
        ),
      ).toStrictEqual({
        _id: MEMBER,
        email: 'tg@example.com',
        mobile: '+66800000201',
        username: 'tg-member',
        address: '',
      });
    });

    it('answers a stored number as the text the schema casts it to', async () => {
      expect(
        seen(
          await harness.port().findMemberForLogin({ mobile: '+66800000202' }),
        ),
      ).toStrictEqual({
        _id: CAST,
        email: '12345',
        mobile: '+66800000202',
        username: 'tg-cast',
        address: '',
      });
    });

    it('matches the identifier exactly, in the field asked', async () => {
      const port = harness.port();
      for (const lookup of [
        { email: 'TG@example.com' },
        { email: 'tg@example.co' },
        { email: ' tg@example.com' },
        { email: 't.@example.com' },
        { email: '+66800000201' },
        { mobile: 'tg@example.com' },
        { mobile: '+6680000020' },
        { email: 'nobody@example.com' },
      ]) {
        expect(await port.findMemberForLogin(lookup)).toBeNull();
      }
    });

    it('propagates the store error', async () => {
      await expect(
        harness.brokenPort().findMemberForLogin({ email: 'tg@example.com' }),
      ).rejects.toMatchObject(
        harness.brokenErrorMatch ?? { name: 'MongoServerError' },
      );
    });
  });
}
