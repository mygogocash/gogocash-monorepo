import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { type ClientSession, Model, Types } from 'mongoose';

import { mongoSessionOf } from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { TermsAcceptance } from 'src/legal-documents/schemas/terms-acceptance.schema';
import { TermsDecision } from 'src/legal-documents/schemas/terms-decision.schema';
import { rawMergeLinkLoader } from 'src/user/merged-account';
import {
  ensureUserReferralCode,
  forwardMergedInviter,
  resolveReferralCodeToUserId as resolveReferralCodeToUserIdMongo,
} from 'src/user/referral-code.util';
import { User } from 'src/user/schemas/user.schema';

import {
  AccountRegistrationPort,
  type RegistrationDecisionWrite,
  type RegistrationOutboxWrite,
  type RegistrationTermsKey,
  type RegistrationTermsWrite,
  type RegistrationTransitionWrite,
  type RegistrationUserRow,
  type RegistrationUserWrite,
} from './account-registration.port';
import { QuestAccountTransition } from './schemas/quest-account-transition.schema';
import { QuestOutbox } from './schemas/quest-outbox.schema';

/**
 * MongoDB side of {@link AccountRegistrationPort}. The queries are the ones
 * `AccountRegistrationService` sent before the move. A duplicate key and
 * every other store error are rethrown unchanged: the compensating path
 * still reads `error.code`.
 */
@Injectable()
export class MongoAccountRegistrationAdapter extends AccountRegistrationPort {
  constructor(
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectModel(TermsAcceptance.name)
    private readonly termsAcceptanceModel: Model<TermsAcceptance>,
    @InjectModel(TermsDecision.name)
    private readonly termsDecisionModel: Model<TermsDecision>,
    @InjectModel(QuestAccountTransition.name)
    private readonly accountTransitionModel: Model<QuestAccountTransition>,
    @InjectModel(QuestOutbox.name)
    private readonly outboxModel: Model<QuestOutbox>,
  ) {
    super();
  }

  async findUserByFirebase(
    idFirebase: string,
    tx: TransactionToken | null,
  ): Promise<RegistrationUserRow | null> {
    const session = this.sessionOf(tx);
    const found = session
      ? await this.userModel.findOne({ id_firebase: idFirebase }, null, {
          session,
        })
      : await this.userModel.findOne({ id_firebase: idFirebase });
    return found ? registrationUserRow(found) : null;
  }

  async findUserById(
    id: string,
    tx: TransactionToken | null,
  ): Promise<RegistrationUserRow | null> {
    const session = this.sessionOf(tx);
    const filter = { _id: objectId(id) };
    const found = session
      ? await this.userModel.findOne(filter, null, { session })
      : await this.userModel.findOne(filter);
    return found ? registrationUserRow(found) : null;
  }

  async createUser(
    document: RegistrationUserWrite,
    tx: TransactionToken | null,
  ): Promise<RegistrationUserRow | null> {
    const session = this.sessionOf(tx);
    const created = session
      ? await this.userModel.create([userDocument(document)], { session })
      : await this.userModel.create([userDocument(document)]);
    const user = created[0];
    return user ? registrationUserRow(user) : null;
  }

  async upsertUserByFirebase(
    idFirebase: string,
    document: RegistrationUserWrite,
    tx: TransactionToken,
  ): Promise<RegistrationUserRow | null> {
    const user = await this.userModel.findOneAndUpdate(
      { id_firebase: idFirebase },
      userDocument(document),
      { upsert: true, returnDocument: 'after', session: mongoSessionOf(tx) },
    );
    return user ? registrationUserRow(user) : null;
  }

  async upsertTermsAcceptance(
    row: RegistrationTermsWrite,
    tx: TransactionToken | null,
  ): Promise<void> {
    const session = this.sessionOf(tx);
    await this.termsAcceptanceModel.updateOne(
      {
        user_id: objectId(row.userId),
        version: row.version,
        content_sha256: row.contentSha256,
      },
      { $setOnInsert: { accepted_at: row.acceptedAt, source: 'registration' } },
      session ? { upsert: true, session } : { upsert: true },
    );
  }

  async deleteRegistrationTerms(
    key: RegistrationTermsKey,
    tx: TransactionToken | null,
  ): Promise<void> {
    const session = this.sessionOf(tx);
    const filter = {
      user_id: objectId(key.userId),
      version: key.version,
      content_sha256: key.contentSha256,
      source: 'registration' as const,
    };
    if (session) await this.termsAcceptanceModel.deleteOne(filter, { session });
    else await this.termsAcceptanceModel.deleteOne(filter);
  }

  async insertTermsDecision(
    row: RegistrationDecisionWrite,
    tx: TransactionToken | null,
  ): Promise<void> {
    const session = this.sessionOf(tx);
    const document = {
      user_id: objectId(row.userId),
      version: row.version,
      content_sha256: row.contentSha256,
      decision: 'accepted' as const,
      decided_at: row.acceptedAt,
      source: 'registration' as const,
    };
    if (session) {
      await this.termsDecisionModel.create([document], { session });
    } else {
      await this.termsDecisionModel.create([document]);
    }
  }

  async insertAccountTransition(
    row: RegistrationTransitionWrite,
    tx: TransactionToken,
  ): Promise<void> {
    await this.accountTransitionModel.create(
      [
        {
          transition_id: row.transition_id,
          user_id: objectId(row.user_id),
          version: row.version,
          registration_source: row.registration_source,
          ...(row.referrer_id
            ? { referrer_id: objectId(row.referrer_id) }
            : {}),
          occurred_at: row.occurred_at,
          payload_hash: row.payload_hash,
        },
      ],
      { session: mongoSessionOf(tx) },
    );
  }

  async insertAccountOutbox(
    row: RegistrationOutboxWrite,
    tx: TransactionToken,
  ): Promise<void> {
    await this.outboxModel.create([row], { session: mongoSessionOf(tx) });
  }

  override async resolveReferralCodeToUserId(
    code: string,
    tx: TransactionToken | null,
  ): Promise<string | null> {
    const owner = await resolveReferralCodeToUserIdMongo(
      this.userModel,
      code,
      this.sessionOf(tx),
    );
    return owner ? owner.toHexString() : null;
  }

  override async resolveKeptInviter(
    referrerId: string,
    tx: TransactionToken | null,
  ): Promise<string | null> {
    const session = this.sessionOf(tx);
    const referrer = await rawMergeLinkLoader(
      this.userModel,
      session,
    )(objectId(referrerId));
    if (!referrer) return null;
    try {
      const kept = await forwardMergedInviter(
        this.userModel,
        referrer,
        session,
      );
      return kept.toHexString();
    } catch {
      return null;
    }
  }

  override async ensureReferralCode(userId: string): Promise<void> {
    await ensureUserReferralCode(this.userModel, objectId(userId));
  }

  private sessionOf(tx: TransactionToken | null): ClientSession | undefined {
    return tx ? mongoSessionOf(tx) : undefined;
  }
}

export const ACCOUNT_REGISTRATION_PORT_PROVIDER: Provider = {
  provide: AccountRegistrationPort,
  useClass: MongoAccountRegistrationAdapter,
};

function objectId(id: string): Types.ObjectId {
  return new Types.ObjectId(id);
}

function userDocument(
  document: RegistrationUserWrite,
): Record<string, unknown> {
  return { ...document, _id: objectId(document._id) };
}

function registrationUserRow(doc: {
  toJSON: () => Record<string, unknown>;
}): RegistrationUserRow {
  return walk(doc.toJSON()) as RegistrationUserRow;
}

function walk(value: unknown): unknown {
  if (value instanceof Date) return value;
  if (
    value &&
    typeof value === 'object' &&
    (value as { _bsontype?: string })._bsontype === 'ObjectId' &&
    typeof (value as { toHexString?: unknown }).toHexString === 'function'
  ) {
    return (value as { toHexString: () => string }).toHexString();
  }
  if (Array.isArray(value)) return value.map(walk);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(
      value as Record<string, unknown>,
    )) {
      out[key] = walk(inner);
    }
    return out;
  }
  return value;
}
