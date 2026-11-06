import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

import {
  MEMBER_MERGE_COLLECTION_INVENTORY,
  MEMBER_MERGE_DISPOSITIONS,
  MEMBER_MERGE_MOVE_FIELDS,
} from './member-merge-collection-inventory';

/**
 * #4336 slice B1: the collection inventory the merge write is built against.
 * Every `@Prop` in apps/api/src that holds a member's id (its name says so,
 * or its options reference the User model) must have a row in
 * `member-merge-collection-inventory.ts` (move, forward or keep), and every
 * row must still name a field that exists. Slice B2 and C
 * build the movers and the forwarding from this table.
 */
const API_SRC = path.resolve(__dirname, '..', '..');

/**
 * A property name that holds a member id: `user_id`, `userId`, `user_ref`,
 * `*_user_id`, `referrer_id`, `inviter_id`, `friend_id`, `owner_id`,
 * `referred_by` and the like. Read with underscores removed and in lower
 * case, so `beneficiaryUserId` and `beneficiary_user_id` match alike. Broad
 * on purpose: a false match costs one `keep` row; a miss costs a merged
 * member's data.
 */
const MEMBER_ID_NAME =
  /(user|member|customer|referrer|referee|inviter|invitee|friend|owner|beneficiary)(id|ids|ref)$/;

export function holdsMemberId(property: string): boolean {
  const name = property.replace(/_/g, '').toLowerCase();
  return (
    MEMBER_ID_NAME.test(name) ||
    name === 'referredby' ||
    // A PostHog distinct id is the member's Mongo id today (#5199 review M1).
    name === 'distinctid' ||
    // The kept account's list of accounts merged into it (#5196 review MR4-4).
    name === 'mergedaccountids'
  );
}

/**
 * `@Prop` options that reference the User model, whatever the property is
 * called (`ref: 'User'`, `ref: "User"` or `ref: User.name`), including a ref
 * inside an array type (#5199 review M1: `ReferralClaim.claimant_id` and
 * `Point.referral_id` hold member ids under names the rule above misses).
 */
const REFS_USER = /\bref\s*:\s*(?:'User'|"User"|`User`|User\.name)(?![\w$])/;

export function refsUserModel(propOptions: string): boolean {
  return REFS_USER.test(propOptions);
}

const DECLARATION =
  /^\s*(?:@\w+(?:\.\w+)*\([^)]*\)\s*)*(?:(?:readonly|declare|public|private|protected|override|static)\s+)*([A-Za-z_$][\w$]*)\s*[?!]?\s*:/;
const CLASS = /\bclass\s+([A-Za-z_$][\w$]*)/g;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return full.endsWith('.ts') && !full.endsWith('.spec.ts') ? [full] : [];
  });
}

/** Blanks comments but keeps line breaks, so a commented example never counts. */
function withoutComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ' '))
    .split('\n')
    .map((line) => (line.trimStart().startsWith('//') ? '' : line))
    .join('\n');
}

function closingParen(source: string, open: number): number {
  let depth = 0;
  for (let index = open; index < source.length; index += 1) {
    if (source[index] === '(') depth += 1;
    else if (source[index] === ')') {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

/**
 * `file::Class.prop` for every `@Prop` in one source that holds a member id:
 * by its name, or because its options reference the User model.
 */
export function memberIdProps(source: string, file: string): string[] {
  const text = withoutComments(source);
  const found: string[] = [];
  let at = text.indexOf('@Prop(');
  while (at !== -1) {
    const close = closingParen(text, at + '@Prop'.length);
    if (close === -1) break;
    const declaration = DECLARATION.exec(text.slice(close + 1, close + 400));
    const classes = [...text.slice(0, at).matchAll(CLASS)];
    const owner = classes[classes.length - 1]?.[1] ?? '?';
    const options = text.slice(at, close + 1);
    if (
      declaration &&
      (holdsMemberId(declaration[1]) || refsUserModel(options))
    ) {
      found.push(`${file}::${owner}.${declaration[1]}`);
    }
    at = text.indexOf('@Prop(', close);
  }
  return found;
}

function scanApi(): string[] {
  return sourceFiles(API_SRC)
    .flatMap((file) => {
      const source = readFileSync(file, 'utf8');
      if (!source.includes('@Prop(')) return [];
      const rel = path.relative(API_SRC, file).split(path.sep).join('/');
      return memberIdProps(source, rel);
    })
    .sort();
}

describe('member merge collection inventory (#4336 slice B1)', () => {
  const scanned = scanApi();
  const listed = MEMBER_MERGE_COLLECTION_INVENTORY.map((row) => row.field);

  it('finds the member-id fields it is meant to find', () => {
    // A floor, so a broken scan cannot pass by finding nothing.
    expect(scanned.length).toBeGreaterThan(80);
    expect(scanned).toEqual(
      expect.arrayContaining([
        'user/schemas/user.schema.ts::User.referred_by',
        'withdraw/schemas/conversion.schema.ts::Conversion.user_id',
        'pdpa/schemas/pdpa-consent.schema.ts::PdpaConsent.userId',
        'involve/schemas/deeplink.schema.ts::Deeplink.user_id',
        // Found only by `ref: 'User'` or as a distinct id (#5199 review M1).
        'user/schemas/referral-claim.schema.ts::ReferralClaim.claimant_id',
        'point/schemas/point.schema.ts::Point.referral_id',
        'analytics/schemas/analytics-outbox.schema.ts::AnalyticsOutbox.distinct_id',
        'analytics/schemas/posthog-person-deletion.schema.ts::PosthogPersonDeletion.distinct_id',
      ]),
    );
  });

  it('classifies every field that holds a member id (add a row for a new one)', () => {
    const unclassified = scanned.filter((field) => !listed.includes(field));
    expect(unclassified).toEqual([]);
  });

  it('names no field that is gone (remove its row)', () => {
    const stale = listed.filter((field) => !scanned.includes(field));
    expect(stale).toEqual([]);
  });

  it('lists each field once, with a disposition, a slice where work is owed, and a reason', () => {
    expect(new Set(listed).size).toBe(listed.length);
    for (const row of MEMBER_MERGE_COLLECTION_INVENTORY) {
      expect({
        field: row.field,
        ok: MEMBER_MERGE_DISPOSITIONS.includes(row.disposition),
      }).toEqual({ field: row.field, ok: true });
      const owed = row.disposition !== 'keep';
      expect({
        field: row.field,
        slice: owed
          ? ['B2', 'C'].includes(String(row.slice))
          : row.slice === null,
      }).toEqual({ field: row.field, slice: true });
      expect({ field: row.field, why: row.why.length > 10 }).toEqual({
        field: row.field,
        why: true,
      });
    }
  });

  it('moves the money and the member data the spec names (AC 7 to 10, 14)', () => {
    expect(MEMBER_MERGE_MOVE_FIELDS).toEqual(
      expect.arrayContaining([
        'withdraw/schemas/conversion.schema.ts::Conversion.user_id',
        'withdraw/schemas/withdraw.schema.ts::Withdraw.user_id',
        'withdraw/schemas/withdrawMethod.schema.ts::WithdrawMethod.user_id',
        'admin/wallets/schemas/wallet-adjustment.schema.ts::WalletAdjustment.user_id',
        'withdraw/schemas/payout-record.schema.ts::PayoutRecord.user_id',
        'point/schemas/point.schema.ts::Point.user_id',
        'user/schemas/user.schema.ts::User.referred_by',
        'pdpa/schemas/pdpa-consent.schema.ts::PdpaConsent.userId',
        'user/schemas/user-identity.schema.ts::UserIdentity.user_id',
      ]),
    );
  });

  // #4336 push-device review M-D1: a device registration is a session, not
  // member data. The merge deletes the closed account's devices as a
  // sign-out would; the next forwarded sign-in registers them again.
  it('removes push devices at the merge, like a sign-out, and still needs a mover for them', () => {
    const row = MEMBER_MERGE_COLLECTION_INVENTORY.find(
      (entry) =>
        entry.field ===
        'notification/schemas/push-device.schema.ts::PushDevice.user_id',
    );
    expect(row).toMatchObject({ disposition: 'remove', slice: 'C' });
    expect(row?.why).toMatch(/sign-out/);
    expect(MEMBER_MERGE_MOVE_FIELDS).toContain(
      'notification/schemas/push-device.schema.ts::PushDevice.user_id',
    );
  });

  it('keeps referral payouts and forwards the merged pointer, the clicks and the store id', () => {
    const disposition = (field: string) =>
      MEMBER_MERGE_COLLECTION_INVENTORY.find((row) => row.field === field)
        ?.disposition;
    expect(
      disposition(
        'point/schemas/referral-payout.schema.ts::ReferralPayout.referrer_id',
      ),
    ).toBe('keep');
    expect(
      disposition('user/schemas/user.schema.ts::User.merged_into_user_id'),
    ).toBe('forward');
    expect(
      disposition('involve/schemas/deeplink.schema.ts::Deeplink.user_id'),
    ).toBe('forward');
    expect(
      disposition('user/schemas/user.schema.ts::User.revenuecat_app_user_id'),
    ).toBe('forward');
  });

  // #5199 review M1 and L8.
  it('forwards a referral claim naming the closed account, and moves claimed social rewards', () => {
    const row = (field: string) =>
      MEMBER_MERGE_COLLECTION_INVENTORY.find((entry) => entry.field === field);
    expect(
      row('user/schemas/referral-claim.schema.ts::ReferralClaim.claimant_id'),
    ).toMatchObject({ disposition: 'forward', slice: 'C' });
    // Kept on the closed id, the kept account could claim the same quest's
    // social rewards again: the payout key names the account.
    expect(
      row('point/schemas/social-reward.schema.ts::SocialReward.user_id'),
    ).toMatchObject({ disposition: 'move', slice: 'B2' });
    expect(MEMBER_MERGE_MOVE_FIELDS).toContain(
      'point/schemas/social-reward.schema.ts::SocialReward.user_id',
    );
  });

  describe('the scan', () => {
    it('fails on a new schema that holds a member id', () => {
      const source = `
        @Schema({ collection: 'new_rewards' })
        export class NewReward {
          @Prop({ type: MongooseSchema.Types.ObjectId, required: true })
          user_id: Types.ObjectId;

          @Prop({ type: String })
          beneficiaryUserId?: string;

          // @Prop() commented_user_id: string;
          @Prop({ type: Number })
          amount: number;
        }`;
      const found = memberIdProps(
        source,
        'rewards/schemas/new-reward.schema.ts',
      );
      expect(found).toEqual([
        'rewards/schemas/new-reward.schema.ts::NewReward.user_id',
        'rewards/schemas/new-reward.schema.ts::NewReward.beneficiaryUserId',
      ]);
      expect(found.filter((field) => !listed.includes(field))).toHaveLength(2);
    });

    it('fails on a field that references the User model under any name, and on a distinct id', () => {
      const source = `
        @Schema({ collection: 'new_claims' })
        export class NewClaim {
          @Prop({ type: Types.ObjectId, ref: 'User', required: false })
          claimant_id?: Types.ObjectId;

          @Prop({
            type: [{ type: MongooseSchema.Types.ObjectId, ref: User.name }],
          })
          witnesses: Types.ObjectId[];

          @Prop({ type: String, required: true })
          distinct_id: string;

          @Prop({ type: Types.ObjectId, ref: 'UserAdmin' })
          reviewer: Types.ObjectId;

          @Prop({ type: Types.ObjectId, ref: 'Offer' })
          offer: Types.ObjectId;
        }`;
      const found = memberIdProps(source, 'claims/schemas/new-claim.schema.ts');
      expect(found).toEqual([
        'claims/schemas/new-claim.schema.ts::NewClaim.claimant_id',
        'claims/schemas/new-claim.schema.ts::NewClaim.witnesses',
        'claims/schemas/new-claim.schema.ts::NewClaim.distinct_id',
      ]);
    });

    it.each([
      ["{ type: Types.ObjectId, ref: 'User' }", true],
      ['{ type: Types.ObjectId, ref: "User" }', true],
      ['{ type: Types.ObjectId, ref: User.name }', true],
      ["{ type: Types.ObjectId, ref: 'UserAdmin' }", false],
      ['{ type: Types.ObjectId, ref: UserAdmin.name }', false],
      ["{ type: String, default: 'User' }", false],
    ])(
      'reads @Prop(%s) as a reference to the User model: %s',
      (options, expected) => {
        expect(refsUserModel(`@Prop(${options})`)).toBe(expected);
      },
    );

    it.each([
      ['user_id', true],
      ['userId', true],
      ['referred_by', true],
      ['merged_into_user_id', true],
      ['owner_id', true],
      ['user_ref', true],
      ['distinct_id', true],
      ['distinctId', true],
      ['username', false],
      ['id_firebase', false],
      ['actor_label', false],
      ['owner_token', false],
    ])('reads %s as a member id: %s', (name, expected) => {
      expect(holdsMemberId(name)).toBe(expected);
    });
  });
});
