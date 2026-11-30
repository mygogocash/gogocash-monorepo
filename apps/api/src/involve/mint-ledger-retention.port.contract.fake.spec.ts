import { Types } from 'mongoose';

import { MongoMintLedgerRetentionAdapter } from './mint-ledger-retention.mongo.adapter';
import { describeMintLedgerRetentionPortContract } from './mint-ledger-retention.port.contract';

type Doc = Record<string, unknown>;

describe('MongoMintLedgerRetentionAdapter contract on stand-ins (#6398 Part 3)', () => {
  let reservations: Doc[];
  let users: Doc[];

  const reservationModel = {
    find: jest.fn((filter: Doc) => {
      const rows = reservations.filter((doc) => {
        if (doc.status !== filter.status) return false;
        const expires = new Date(String(doc.expires_at)).getTime();
        const gt = (filter.expires_at as Doc).$gt as Date;
        const lte = (filter.expires_at as Doc).$lte as Date;
        return expires > gt.getTime() && expires <= lte.getTime();
      });
      return {
        sort: () => ({
          limit: (count: number) => ({
            lean: async () => rows.slice(0, count),
          }),
        }),
      };
    }),
    updateOne: jest.fn(async (filter: Doc, update: Doc) => {
      const doc = reservations.find((row) => row._id === filter._id);
      if (!doc) return { matchedCount: 0 };
      const next = (update.$max as Doc | undefined)?.expires_at as Date;
      const current = doc.expires_at as Date;
      if (current < next) doc.expires_at = next;
      return { matchedCount: 1 };
    }),
  };

  const userModel = {
    find: jest.fn(() => ({
      select: () => ({
        lean: async () =>
          users.filter(
            (row) =>
              row.anonymized_at == null && row.deletion_requested_at == null,
          ),
      }),
    })),
  };

  describeMintLedgerRetentionPortContract('fake store', () => ({
    port: () =>
      new MongoMintLedgerRetentionAdapter(
        reservationModel as never,
        {} as never,
        userModel as never,
        {} as never,
      ),
    reset: async () => {
      reservations = [];
      users = [];
    },
    seedReservations: async (rows) => {
      reservations.push(...rows);
    },
    seedUsers: async (rows) => {
      users.push(
        ...rows.map((row) => ({
          ...row,
          _id: row._id ?? new Types.ObjectId(),
        })),
      );
    },
    reservations: async () => reservations.map((row) => ({ ...row })),
  }));
});
