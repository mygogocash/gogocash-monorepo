#!/usr/bin/env node
/**
 * READ-ONLY cashback audit for #963.
 *
 * Usage:
 *   LABEL=railway-beta MONGO_URI=… node apps/api/scripts/audit-user-cashback-963.mjs
 *   LABEL=atlas USER_ID=695603b1e1e210338c1d2bd8 EMAIL=benzakoong@gmail.com node …
 *
 * Never prints connection strings or full PII dumps — aggregates + ids only.
 */
import { MongoClient, ObjectId } from 'mongodb';

import { resolveLinkedMyCashbackIds } from '../src/user/mycashback-link.ts';

const USER_ID = (process.env.USER_ID || '695603b1e1e210338c1d2bd8').trim();
const EMAIL = (process.env.EMAIL || 'benzakoong@gmail.com')
  .trim()
  .toLowerCase();
const LABEL = process.env.LABEL || 'mongo';
const SAMPLE_N = Number(process.env.SAMPLE_N || 8);

function redactUri(uri) {
  try {
    const parsed = new URL(uri);
    const auth = parsed.username ? '<user>:<redacted>@' : '';
    return `${parsed.protocol}//${auth}${parsed.host}${parsed.pathname}`;
  } catch {
    return '<unparseable uri>';
  }
}

function affSub1(userId) {
  return `user_id:${userId}`;
}

// Mirror of approvedConversionStatusMongoMatch() in
// apps/api/src/common/conversion-status.ts. Legacy rows may store 'paid',
// mixed case, or surrounding whitespace; an exact 'approved' match would
// understate this audit's totals and hide the very rows it exists to find.
const APPROVED_STATUS_MATCH = {
  $in: [/^\s*approved\s*$/i, /^\s*paid\s*$/i],
};

// Same fold the API applies on read: trim, lowercase, paid -> approved.
function canonicalConversionStatus(value) {
  const normalized = String(value ?? '')
    .trim()
    .toLowerCase();
  return normalized === 'paid' ? 'approved' : normalized;
}

function exactScope(oid) {
  return {
    $or: [{ user_id: oid }, { aff_sub1: affSub1(String(oid)) }],
  };
}

function rowPayout(row) {
  const n = Number(row.payout ?? row.user_earnings ?? row.user_earning ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function sumEarnings(rows) {
  return rows.reduce((acc, row) => acc + rowPayout(row), 0);
}

function thbFromBalanceField(balance) {
  if (!Array.isArray(balance)) return 0;
  return balance.reduce((acc, b) => {
    if (b?.currency && b.currency !== 'THB') return acc;
    const n = Number(b?.amount || 0);
    return acc + (Number.isFinite(n) ? n : 0);
  }, 0);
}

async function auditUser(db, oid) {
  const conversions = db.collection('conversions');
  const users = db.collection('users');
  const mycashbacks = db.collection('usermycashbacks');
  const withdrawals = db.collection('withdraws');

  const user =
    (await users.findOne(
      { _id: oid },
      {
        projection: {
          email: 1,
          username: 1,
          mobile: 1,
          verified_phone_e164: 1,
          mycashback_linked_ids: 1,
          disabled: 1,
          provider: 1,
        },
      },
    )) ||
    (await users.findOne(
      { email: EMAIL },
      {
        projection: {
          email: 1,
          username: 1,
          mobile: 1,
          verified_phone_e164: 1,
          mycashback_linked_ids: 1,
          disabled: 1,
          provider: 1,
        },
      },
    ));

  const resolvedId = user?._id ? String(user._id) : String(oid);
  const resolvedOid = user?._id ?? oid;

  const exactFilter = exactScope(resolvedOid);
  const looseFilter = {
    $or: [
      { user_id: resolvedOid },
      { aff_sub1: { $regex: resolvedId, $options: 'i' } },
      ...(EMAIL
        ? [
            {
              aff_sub1: {
                $regex: EMAIL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
                $options: 'i',
              },
            },
          ]
        : []),
    ],
  };

  const [
    exactCount,
    looseCount,
    exactApproved,
    looseApproved,
    exactAll,
    looseOnly,
    withdrawCount,
    withdrawSumAgg,
  ] = await Promise.all([
    conversions.countDocuments(exactFilter),
    conversions.countDocuments(looseFilter),
    conversions
      .find({ ...exactFilter, conversion_status: APPROVED_STATUS_MATCH })
      .project({
        payout: 1,
        conversion_status: 1,
        offer_id: 1,
        conversion_id: 1,
      })
      .toArray(),
    conversions
      .find({ ...looseFilter, conversion_status: APPROVED_STATUS_MATCH })
      .project({ payout: 1, conversion_status: 1 })
      .toArray(),
    conversions
      .find(exactFilter)
      .project({
        conversion_id: 1,
        conversion_status: 1,
        payout: 1,
        offer_name: 1,
        user_id: 1,
        aff_sub1: 1,
      })
      .toArray(),
    conversions
      .find({
        $and: [
          looseFilter,
          {
            $nor: [{ user_id: resolvedOid }, { aff_sub1: affSub1(resolvedId) }],
          },
        ],
      })
      .project({
        conversion_id: 1,
        conversion_status: 1,
        payout: 1,
        aff_sub1: 1,
      })
      .limit(20)
      .toArray(),
    withdrawals.countDocuments({
      $or: [{ user_id: resolvedOid }, { user: resolvedOid }],
    }),
    withdrawals
      .aggregate([
        {
          $match: {
            $or: [{ user_id: resolvedOid }, { user: resolvedOid }],
          },
        },
        {
          $group: {
            _id: '$status',
            total: { $sum: { $toDouble: { $ifNull: ['$amount', 0] } } },
            n: { $sum: 1 },
          },
        },
      ])
      .toArray(),
  ]);

  // MyCashback: by linked ids, then by phone/email contact on user doc. The
  // linked ids are read through the money-path resolver (#3180), so a string
  // element still finds its account and one account counts once.
  const linkedIds = resolveLinkedMyCashbackIds(user);
  let mcbByLink = [];
  if (linkedIds.length > 0) {
    mcbByLink = await mycashbacks
      .find({ _id: { $in: linkedIds } })
      .project({
        phoneNumber: 1,
        email: 1,
        balance: 1,
        availableBalance: 1,
        totalCashback: 1,
      })
      .toArray()
      .catch(() => []);
  }

  const phoneCandidates = [user?.verified_phone_e164, user?.mobile].filter(
    (v) => typeof v === 'string' && v.trim(),
  );

  const contactOr = [];
  if (EMAIL) contactOr.push({ email: EMAIL }, { email: user?.email });
  for (const phone of phoneCandidates) {
    contactOr.push({ phoneNumber: phone });
    // Thai variants often stored without +66 / with leading 0
    const digits = phone.replace(/\D/g, '');
    if (digits) {
      contactOr.push({ phoneNumber: digits });
      if (digits.startsWith('66') && digits.length > 2) {
        contactOr.push({ phoneNumber: `0${digits.slice(2)}` });
        contactOr.push({ phoneNumber: `+${digits}` });
      }
    }
  }

  let mcbByContact = [];
  if (contactOr.length > 0) {
    mcbByContact = await mycashbacks
      .find({ $or: contactOr })
      .project({
        phoneNumber: 1,
        email: 1,
        balance: 1,
        availableBalance: 1,
        totalCashback: 1,
        cashbackBalance: 1,
      })
      .limit(20)
      .toArray()
      .catch(() => []);
  }

  const statusTotals = {};
  for (const row of exactAll) {
    const st = canonicalConversionStatus(row.conversion_status) || 'unknown';
    statusTotals[st] = (statusTotals[st] || 0) + rowPayout(row);
  }

  return {
    userFound: Boolean(user),
    userId: resolvedId,
    emailMasked: user?.email
      ? `${String(user.email).slice(0, 2)}***@${String(user.email).split('@')[1] || '?'}`
      : null,
    username: user?.username || null,
    provider: user?.provider || null,
    hasPhone: Boolean(user?.verified_phone_e164 || user?.mobile),
    mycashbackLinkedCount: linkedIds.length,
    exactCount,
    looseCount,
    looseOnlyCount: looseOnly.length,
    looseOnlySample: looseOnly.map((r) => ({
      conversion_id: r.conversion_id,
      status: r.conversion_status,
      payout: r.payout,
      aff_sub1: r.aff_sub1,
    })),
    exactApprovedSum: Number(sumEarnings(exactApproved).toFixed(2)),
    looseApprovedSum: Number(sumEarnings(looseApproved).toFixed(2)),
    statusTotals: Object.fromEntries(
      Object.entries(statusTotals).map(([k, v]) => [k, Number(v.toFixed(2))]),
    ),
    exactRows: exactAll.map((r) => ({
      conversion_id: r.conversion_id,
      status: r.conversion_status,
      payout: r.payout,
      has_user_id: Boolean(r.user_id),
      aff_sub1: r.aff_sub1,
    })),
    withdrawals: {
      count: withdrawCount,
      byStatus: withdrawSumAgg,
    },
    mycashback: {
      linkedDocs: mcbByLink.length,
      contactDocs: mcbByContact.length,
      linkedBalances: mcbByLink.map((d) => ({
        id: String(d._id),
        thb: Number(thbFromBalanceField(d.balance).toFixed(2)),
      })),
      contactBalances: mcbByContact.map((d) => ({
        id: String(d._id),
        thb: Number(thbFromBalanceField(d.balance).toFixed(2)),
        hasEmail: Boolean(d.email),
        hasPhone: Boolean(d.phoneNumber),
      })),
      contactThbTotal: Number(
        mcbByContact
          .reduce((acc, d) => acc + thbFromBalanceField(d.balance), 0)
          .toFixed(2),
      ),
    },
  };
}

async function sampleOtherUsers(db) {
  const conversions = db.collection('conversions');
  const users = db.collection('users');
  const mycashbacks = db.collection('usermycashbacks');

  // Most users only have aff_sub1 today (user_id often null). Rank by aff_sub1.
  const top = await conversions
    .aggregate([
      {
        $match: {
          conversion_status: APPROVED_STATUS_MATCH,
          aff_sub1: { $regex: '^user_id:[0-9a-fA-F]{24}$' },
        },
      },
      {
        $group: {
          _id: '$aff_sub1',
          approvedSum: { $sum: { $toDouble: { $ifNull: ['$payout', 0] } } },
          n: { $sum: 1 },
        },
      },
      { $sort: { approvedSum: -1 } },
      { $limit: SAMPLE_N },
    ])
    .toArray();

  const samples = [];
  for (const row of top) {
    const hex = String(row._id).replace(/^user_id:/, '');
    if (!ObjectId.isValid(hex)) continue;
    const oid = new ObjectId(hex);
    const exact = await conversions.countDocuments(exactScope(oid));
    const loose = await conversions.countDocuments({
      $or: [{ user_id: oid }, { aff_sub1: { $regex: hex, $options: 'i' } }],
    });
    const user = await users.findOne(
      { _id: oid },
      {
        projection: {
          mycashback_linked_ids: 1,
          email: 1,
          mobile: 1,
          verified_phone_e164: 1,
        },
      },
    );
    // The accounts settlement would see (#3180): a raw array length counts one
    // account once per representation and counts elements the resolver drops.
    const linkedCount = resolveLinkedMyCashbackIds(user).length;
    let mcbContactThb = 0;
    const contactOr = [];
    if (user?.email)
      contactOr.push({ email: String(user.email).toLowerCase() });
    for (const phone of [user?.verified_phone_e164, user?.mobile].filter(
      Boolean,
    )) {
      contactOr.push({ phoneNumber: phone });
    }
    if (contactOr.length > 0) {
      const docs = await mycashbacks
        .find({ $or: contactOr })
        .project({ balance: 1 })
        .limit(5)
        .toArray();
      for (const d of docs) {
        if (Array.isArray(d.balance)) {
          for (const b of d.balance) {
            if (b?.currency === 'THB') mcbContactThb += Number(b.amount || 0);
          }
        }
      }
    }
    samples.push({
      userId: hex,
      approvedSumAffSub1: Number(row.approvedSum.toFixed(2)),
      approvedConversionCount: row.n,
      exactScopeCount: exact,
      looseScopeCount: loose,
      underCountGap: loose - exact,
      mycashbackLinkedCount: linkedCount,
      mycashbackContactThbUnlinkedAware: Number(mcbContactThb.toFixed(2)),
      mycashbackOrphanRisk: linkedCount === 0 && mcbContactThb > 0,
    });
  }
  return samples;
}

async function main() {
  const uri = process.env.MONGO_URI;
  if (!uri) {
    console.error('MONGO_URI is required');
    process.exit(1);
  }
  if (!ObjectId.isValid(USER_ID)) {
    console.error('USER_ID must be a 24-hex ObjectId');
    process.exit(1);
  }

  const client = new MongoClient(uri, {
    serverSelectionTimeoutMS: 20_000,
    appName: 'gogocash-script-audit-user-cashback-963',
  });
  await client.connect();
  try {
    const dbName = (() => {
      try {
        return new URL(uri).pathname.replace(/^\//, '') || null;
      } catch {
        return null;
      }
    })();
    const db = dbName ? client.db(dbName) : client.db();
    const oid = new ObjectId(USER_ID);

    const report = {
      label: LABEL,
      host: redactUri(uri),
      db: db.databaseName,
      auditedAt: new Date().toISOString(),
      subject: await auditUser(db, oid),
      sampleTopEarners: await sampleOtherUsers(db),
    };

    console.log(JSON.stringify(report, null, 2));
  } finally {
    await client.close();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
