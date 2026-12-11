import type { Types } from 'mongoose';

import { FakeReferral } from './referral.fake';
import { describeReferralPortContract } from './referral.port.contract';

type Row = Record<string, unknown> & { _id: Types.ObjectId };
const visits: Row[] = [];
const programmes: Row[] = [];
const users: Row[] = [];
const funnelDays: Row[] = [];
const linkOpens: Row[] = [];
const codeEntries: Row[] = [];

/* The fake writes its rows in place, so it holds copies of the fixtures. */
const copies = (rows: Row[]) => rows.map((row) => ({ ...row }));
const inIdOrder = (rows: Row[]) =>
  copies(rows).sort((a, b) => String(a._id).localeCompare(String(b._id)));

describeReferralPortContract('fake', {
  port: () =>
    new FakeReferral(
      visits,
      programmes,
      users,
      funnelDays,
      linkOpens,
      codeEntries,
    ),
  brokenPort: () => {
    const port = new FakeReferral(
      visits,
      programmes,
      users,
      funnelDays,
      linkOpens,
      codeEntries,
    );
    port.fail = Object.assign(new Error('reads are refused'), {
      name: 'MongoServerError',
      code: 16608,
    });
    return port;
  },
  withoutProgramme: () => new FakeReferral(visits),
  withoutUsers: () => new FakeReferral(visits, programmes),
  reset: async () => {
    for (const rows of [
      visits,
      programmes,
      users,
      funnelDays,
      linkOpens,
      codeEntries,
    ]) {
      rows.length = 0;
    }
  },
  seedVisits: async (rows) => {
    visits.push(...copies(rows));
  },
  seedProgrammes: async (rows) => {
    programmes.push(...rows);
  },
  seedUsers: async (rows) => {
    users.push(...rows);
  },
  storedVisits: async () =>
    [...visits]
      .map(({ updatedAt: _stamp, ...row }) => ({ ...row }) as Row)
      .sort((a, b) => String(a._id).localeCompare(String(b._id))),
  storedUsers: async () =>
    [...users]
      .map(({ updatedAt: _stamp, ...row }) => ({ ...row }) as Row)
      .sort((a, b) => String(a._id).localeCompare(String(b._id))),
  storedFunnelDays: async () => inIdOrder(funnelDays),
  storedLinkOpens: async () => inIdOrder(linkOpens),
  storedCodeEntries: async () => inIdOrder(codeEntries),
});
