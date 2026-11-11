/**
 * The observations `adjudicateMyCashbackLink` decides on, gathered from Mongo.
 *
 * Moved out of `scripts/adjudicate-mycashback-link.ts` (#1468) so the script
 * and the admin Contested screen (#2889) read the SAME evidence the SAME way.
 * Nothing here infers an owner: it reports who the account's contact details
 * also match (to warn), who already drew money against it (to refuse), and who
 * currently holds the link.
 */
import mongoose, { Types } from 'mongoose';

import { escapeRegexLiteral } from '../common/escape-regex';
import { legacyPhoneVariants } from './mycashback-backfill-claims';
import {
  buildSettledMyCashbackWithdrawPipeline,
  indexSettledMyCashbackWithdraws,
  type SettledMyCashbackWithdrawGroup,
  type SettledMyCashbackWithdrawRow,
} from './mycashback-withdraw-history';

export const MYCASHBACK_OBJECT_ID = /^[a-f0-9]{24}$/i;

/**
 * Every stored rendering of one mobile, for the CONTESTED WARNING only.
 *
 * Starts from `legacyPhoneVariants` (whatever the deleted matcher could reach,
 * this reaches too) and widens with the 0… → +66… direction. Here it decides
 * nothing: it only asks who else might claim this account. Over-warning costs
 * an operator a second look; under-warning moves money to the wrong person.
 */
export function claimantPhoneVariants(raw?: string | null): string[] {
  const value = String(raw ?? '').trim();
  if (value.length === 0) return [];
  const out = new Set<string>(legacyPhoneVariants(value));
  out.add(value);
  if (value.startsWith('+66')) out.add('0' + value.slice(3));
  if (value.startsWith('66')) out.add('0' + value.slice(2));
  if (value.startsWith('0')) {
    out.add('+66' + value.slice(1));
    out.add('66' + value.slice(1));
  }
  return [...out];
}

type LeanQuery<T> = {
  select(projection: Record<string, 0 | 1>): LeanQuery<T>;
  lean(): Promise<T>;
};

/** The read surface the observer needs; satisfied by Mongoose models. */
export type MyCashbackObservationModels = {
  users: {
    findById(id: unknown): LeanQuery<Record<string, unknown> | null>;
    findOne(
      filter: Record<string, unknown>,
    ): LeanQuery<Record<string, unknown> | null>;
    find(filter: Record<string, unknown>): LeanQuery<Record<string, unknown>[]>;
  };
  accounts: {
    findById(id: unknown): LeanQuery<Record<string, unknown> | null>;
  };
  withdraws: {
    aggregate(pipeline: Record<string, unknown>[]): PromiseLike<unknown[]>;
  };
};

export type MyCashbackObservation = {
  account: Record<string, unknown> | null;
  /** The user holding a link to this account today, if any. */
  ownerUserId: string | null;
  /** Every user the account's phone/email also matches (no one excluded). */
  contactClaimantUserIds: string[];
  /** Users named by settled withdrawals stamped with this account. */
  settledOwnerUserIds: string[];
  /** The settled groups themselves, as evidence for the operator. */
  settledGroups: SettledMyCashbackWithdrawGroup[];
  /**
   * #4786: the settled owners whose personal data the purge removed. The
   * verdict never offers one as the pick, and still refuses everyone else
   * on their settled history.
   */
  erasedUserIds: string[];
};

export async function observeMyCashbackAccount(
  models: MyCashbackObservationModels,
  accountId: string,
): Promise<MyCashbackObservation> {
  const accountOid = new Types.ObjectId(accountId);
  const account = await models.accounts.findById(accountOid).lean();
  if (!account) {
    return {
      account: null,
      ownerUserId: null,
      contactClaimantUserIds: [],
      settledOwnerUserIds: [],
      settledGroups: [],
      erasedUserIds: [],
    };
  }

  const owner = await models.users
    .findOne({ mycashback_linked_ids: accountOid })
    .select({ _id: 1 })
    .lean();

  // Matched from the ACCOUNT's contact fields across both Thai mobile formats:
  // the reported contest is one recycled number stored as +66… for one member
  // and 0… for the other. A missing warning reads as uncontested.
  const contactFilters: Record<string, unknown>[] = [];
  const phoneVariants = claimantPhoneVariants(
    typeof account.phoneNumber === 'string' ? account.phoneNumber : undefined,
  );
  if (phoneVariants.length > 0) {
    contactFilters.push({ mobile: mongoose.trusted({ $in: phoneVariants }) });
    contactFilters.push({
      verified_phone_e164: mongoose.trusted({ $in: phoneVariants }),
    });
  }
  if (typeof account.email === 'string' && account.email.trim()) {
    contactFilters.push({
      email: mongoose.trusted({
        $regex: `^${escapeRegexLiteral(account.email.trim())}$`,
        $options: 'i',
      }),
    });
  }
  const claimants = contactFilters.length
    ? await models.users.find({ $or: contactFilters }).select({ _id: 1 }).lean()
    : [];

  // Narrowed to this account first; the grouping and index are the script's.
  const settledRows = (await models.withdraws.aggregate([
    {
      $match: {
        mycashback_id: mongoose.trusted({ $in: [accountOid, accountId] }),
      },
    },
    ...buildSettledMyCashbackWithdrawPipeline(),
  ])) as SettledMyCashbackWithdrawRow[];
  const settled = indexSettledMyCashbackWithdraws(settledRows);
  const settledOwnerUserIds = [
    ...(settled.usersByAccount.get(String(accountOid)) ?? new Set<string>()),
  ].sort();
  // One read by _id, only when money settled against the account.
  const erased = settledOwnerUserIds.length
    ? await models.users
        .find({
          _id: mongoose.trusted({
            $in: settledOwnerUserIds
              .filter((id) => MYCASHBACK_OBJECT_ID.test(id))
              .map((id) => new Types.ObjectId(id)),
          }),
          anonymized_at: mongoose.trusted({ $ne: null }),
        })
        .select({ _id: 1 })
        .lean()
    : [];

  return {
    account,
    ownerUserId: owner ? String(owner._id) : null,
    contactClaimantUserIds: [
      ...new Set(claimants.map((row) => String(row._id))),
    ].sort(),
    settledOwnerUserIds,
    settledGroups: settled.groups.filter(
      (group) => group.mycashbackId === String(accountOid),
    ),
    erasedUserIds: [...new Set(erased.map((row) => String(row._id)))].sort(),
  };
}
