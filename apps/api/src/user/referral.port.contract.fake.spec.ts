import type { Types } from 'mongoose';

import { FakeReferral } from './referral.fake';
import { describeReferralPortContract } from './referral.port.contract';

type Row = Record<string, unknown> & { _id: Types.ObjectId };
const visits: Row[] = [];
const programmes: Row[] = [];
const claims: Row[] = [];

describeReferralPortContract('fake', {
  port: () => Object.assign(new FakeReferral(visits, programmes), { claims }),
  brokenPort: () => {
    const port = Object.assign(new FakeReferral(visits, programmes), {
      claims,
    });
    port.fail = Object.assign(new Error('reads are refused'), {
      name: 'MongoServerError',
      code: 16608,
    });
    return port;
  },
  withoutProgramme: () => new FakeReferral(visits),
  withoutClaims: () => new FakeReferral(visits, programmes),
  reset: async () => {
    visits.length = 0;
    programmes.length = 0;
    claims.length = 0;
  },
  seedVisits: async (rows) => {
    visits.push(...rows);
  },
  seedProgrammes: async (rows) => {
    programmes.push(...rows);
  },
  seedClaims: async (rows) => {
    claims.push(...rows);
  },
  storedVisits: async () =>
    [...visits]
      .map(({ updatedAt: _stamp, ...row }) => ({ ...row }) as Row)
      .sort((a, b) => String(a._id).localeCompare(String(b._id))),
});
