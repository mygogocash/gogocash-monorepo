import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { type ClientSession } from 'mongoose';
import {
  isMongoDuplicateKey,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import {
  TransactionPort,
  type TransactionToken,
} from 'src/data-access/transaction.port';
import { Offer } from 'src/offer/schemas/offer.schema';
import { Point } from 'src/point/schemas/point.schema';
import { Quest } from 'src/point/schemas/quest.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';

import { QuestProvisionalScoreEnginePort } from './quest-provisional-score.engine.port';
import { QuestConversionScoreEvent } from './schemas/quest-conversion-score-event.schema';
import { QuestConversionScoreState } from './schemas/quest-conversion-score-state.schema';
import { QuestProvisionalScoreLease } from './schemas/quest-provisional-score-lease.schema';
import { QuestUserScoreProjection } from './schemas/quest-user-score-projection.schema';

type AnyModel = {
  find?: (...args: unknown[]) => QueryChain;
  findById?: (...args: unknown[]) => QueryChain;
  findOne?: (...args: unknown[]) => QueryChain;
  findOneAndUpdate?: (...args: unknown[]) => Promise<unknown>;
  updateOne?: (...args: unknown[]) => Promise<{ matchedCount?: number }>;
  create?: (...args: unknown[]) => Promise<unknown>;
  collection?: {
    countDocuments: (
      filter: unknown,
      options: { session?: ClientSession },
    ) => Promise<number>;
  };
  db?: { startSession: () => Promise<ClientSession> };
};

type QueryChain = {
  lean: () => Promise<unknown>;
  select?: (fields: string) => QueryChain;
  limit?: (n: number) => QueryChain;
  sort?: (order: Record<string, number>) => QueryChain;
  session?: (session: ClientSession) => QueryChain;
};

export type EngineModelBag = {
  quest?: AnyModel;
  conversion?: AnyModel;
  point?: AnyModel;
  offer?: AnyModel;
  event?: AnyModel;
  state?: AnyModel;
  projection?: AnyModel;
  lease?: AnyModel;
};

/**
 * The session a token stands for. A caller that already holds the session
 * (the worker, and the positional constructor the leaderboard spec uses)
 * passes that session object as the token; `run` on the application
 * connection passes a real token. Both reach the driver as the same session.
 */
function sessionOf(tx?: TransactionToken): ClientSession | undefined {
  if (!tx) return undefined;
  try {
    return mongoSessionOf(tx);
  } catch (error) {
    // A caller-owned session (a real one the token could not be made for,
    // or a stand-in a spec passed) is the token. A port token never is.
    if (error instanceof TypeError) return tx as unknown as ClientSession;
    throw error;
  }
}

function lean(query: QueryChain | undefined): Promise<unknown> {
  if (!query || typeof query.lean !== 'function') return Promise.resolve(null);
  return query.lean();
}

/**
 * MongoDB behind {@link QuestProvisionalScoreEnginePort}. Every call keeps
 * today's filter, projection, sort, limit, upsert and session. A duplicate
 * on the point-gap lease is a lost race (`null`); any other store error is
 * rethrown unchanged.
 */
@Injectable()
export class MongoQuestProvisionalScoreEngineAdapter extends QuestProvisionalScoreEnginePort {
  constructor(
    @InjectModel(Quest.name) private readonly questModel: AnyModel,
    @InjectModel(Conversion.name) private readonly conversionModel: AnyModel,
    @InjectModel(Point.name) private readonly pointModel: AnyModel,
    @InjectModel(Offer.name) private readonly offerModel: AnyModel,
    @InjectModel(QuestConversionScoreEvent.name)
    private readonly eventModel: AnyModel,
    @InjectModel(QuestConversionScoreState.name)
    private readonly stateModel: AnyModel,
    @InjectModel(QuestUserScoreProjection.name)
    private readonly projectionModel: AnyModel,
    @InjectModel(QuestProvisionalScoreLease.name)
    private readonly leaseModel: AnyModel,
  ) {
    super();
  }

  /**
   * Positional constructors pass the models they have: the service passes
   * seven, the point-gap scanner two. A model left out refuses every call,
   * naming the model, so a mis-wired engine fails loud instead of reading
   * nothing (#6929 review H1: `{}` answered `null` to every read).
   */
  static fromModels(
    models: EngineModelBag,
  ): MongoQuestProvisionalScoreEngineAdapter {
    const missing = (name: keyof EngineModelBag): AnyModel => {
      const refuse = (): never => {
        throw new Error(`Quest score engine has no ${name} model.`);
      };
      return {
        find: refuse,
        findById: refuse,
        findOne: refuse,
        findOneAndUpdate: refuse,
        updateOne: refuse,
        create: refuse,
        collection: { countDocuments: refuse },
      };
    };
    return new MongoQuestProvisionalScoreEngineAdapter(
      models.quest ?? missing('quest'),
      models.conversion ?? missing('conversion'),
      models.point ?? missing('point'),
      models.offer ?? missing('offer'),
      models.event ?? missing('event'),
      models.state ?? missing('state'),
      models.projection ?? missing('projection'),
      models.lease ?? missing('lease'),
    );
  }

  findQuestById(id: unknown, tx?: TransactionToken): Promise<unknown> {
    const session = sessionOf(tx);
    const query = session
      ? this.questModel.findById?.(id, null, { session })
      : this.questModel.findById?.(id);
    return lean(query);
  }

  findConversionById(id: unknown, tx?: TransactionToken): Promise<unknown> {
    const session = sessionOf(tx);
    const query = session
      ? this.conversionModel.findById?.(id, null, { session })
      : this.conversionModel.findById?.(id);
    return lean(query);
  }

  findState(
    filter: Record<string, unknown>,
    tx?: TransactionToken,
  ): Promise<unknown> {
    const session = sessionOf(tx);
    const query = session
      ? this.stateModel.findOne?.(filter, null, { session })
      : this.stateModel.findOne?.(filter);
    return lean(query);
  }

  async findPurchasePoints(conversionId: unknown): Promise<unknown[]> {
    const query = this.pointModel.find?.({
      conversion_id: conversionId,
      action: 'purchase',
      type: 'add',
    });
    const limited = query?.select?.('point user_id')?.limit?.(2);
    const rows = await lean(limited);
    return Array.isArray(rows) ? rows : [];
  }

  findProjection(
    filter: Record<string, unknown>,
    tx?: TransactionToken,
  ): Promise<unknown> {
    return Promise.resolve(
      this.projectionModel.findOne?.(filter, null, { session: sessionOf(tx) }),
    ).then((doc) => plain(doc));
  }

  findEvent(
    filter: Record<string, unknown>,
    tx?: TransactionToken,
  ): Promise<unknown> {
    return Promise.resolve(
      this.eventModel.findOne?.(filter, null, { session: sessionOf(tx) }),
    ).then((doc) => plain(doc));
  }

  async countEvents(
    filter: Record<string, unknown>,
    tx?: TransactionToken,
  ): Promise<number> {
    const count = this.eventModel.collection?.countDocuments;
    if (!count) return 0;
    return count.call(this.eventModel.collection, filter, {
      session: sessionOf(tx),
    });
  }

  async createEvent(
    doc: Record<string, unknown>,
    tx: TransactionToken,
  ): Promise<void> {
    await this.eventModel.create?.([doc], { session: sessionOf(tx) });
  }

  async updateState(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    tx: TransactionToken,
  ): Promise<{ matchedCount: number }> {
    const updated = await this.stateModel.updateOne?.(filter, update, {
      session: sessionOf(tx),
    });
    return { matchedCount: Number(updated?.matchedCount ?? 0) };
  }

  async createState(
    doc: Record<string, unknown>,
    tx: TransactionToken,
  ): Promise<void> {
    await this.stateModel.create?.([doc], { session: sessionOf(tx) });
  }

  async findStates(
    filter: Record<string, unknown>,
    tx?: TransactionToken,
  ): Promise<unknown[]> {
    const query = this.stateModel.find?.(filter, null, {
      session: sessionOf(tx),
    });
    const rows = await lean(query);
    return Array.isArray(rows) ? rows : [];
  }

  async findOffers(
    filter: Record<string, unknown>,
    tx?: TransactionToken,
  ): Promise<unknown[]> {
    const query = this.offerModel.find?.(filter, null, {
      session: sessionOf(tx),
    });
    const selected = query?.select?.('merchant_id extra_point');
    const rows = await lean(selected ?? query);
    return Array.isArray(rows) ? rows : [];
  }

  async findPoints(
    filter: Record<string, unknown>,
    tx?: TransactionToken,
  ): Promise<unknown[]> {
    const fields =
      '_id user_id point type action createdAt updatedAt idempotency_key';
    const query = this.pointModel.find?.(filter, null, {
      session: sessionOf(tx),
    });
    const selected = query?.select?.(fields);
    const rows = await lean(selected ?? query);
    return Array.isArray(rows) ? rows : [];
  }

  upsertProjection(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    tx: TransactionToken,
  ): Promise<unknown> {
    return Promise.resolve(
      this.projectionModel.findOneAndUpdate?.(filter, update, {
        upsert: true,
        returnDocument: 'after',
        session: sessionOf(tx),
      }),
    ).then((doc) => plain(doc));
  }

  findPointById(id: unknown, tx?: TransactionToken): Promise<unknown> {
    const session = sessionOf(tx);
    const query = session
      ? this.pointModel.findById?.(id, null, { session })
      : this.pointModel.findById?.(id);
    return lean(query);
  }

  async findQuests(filter: Record<string, unknown>): Promise<unknown[]> {
    const query = this.questModel.find?.(filter);
    const selected = query?.select?.('_id provisional_scoring');
    const rows = await lean(selected ?? query);
    return Array.isArray(rows) ? rows : [];
  }

  async acquirePointGapLease(
    leaseKey: string,
    now: Date,
    ownerToken: string,
    expiresAt: Date,
  ): Promise<Record<string, unknown> | null> {
    try {
      const lease = await this.leaseModel.findOneAndUpdate?.(
        {
          lease_key: leaseKey,
          $or: [
            { expires_at: { $lte: now } },
            { owner_token: ownerToken },
            { expires_at: { $exists: false } },
          ],
        },
        {
          $setOnInsert: { lease_key: leaseKey },
          $set: { owner_token: ownerToken, expires_at: expiresAt },
        },
        { upsert: true, returnDocument: 'after' },
      );
      return (lease as Record<string, unknown> | null) ?? null;
    } catch (error) {
      if (isMongoDuplicateKey(error)) return null;
      throw error;
    }
  }

  async renewPointGapLease(
    leaseKey: string,
    ownerToken: string,
    expiresAt: Date,
  ): Promise<{ matchedCount: number }> {
    const renewed = await this.leaseModel.updateOne?.(
      { lease_key: leaseKey, owner_token: ownerToken },
      { $set: { expires_at: expiresAt } },
    );
    return { matchedCount: Number(renewed?.matchedCount ?? 0) };
  }

  async scanPointGap(
    filter: Record<string, unknown>,
    limit: number,
  ): Promise<unknown[]> {
    const query = this.pointModel.find?.(filter);
    const sorted = query?.sort?.({ updatedAt: 1, _id: 1 });
    const limited = sorted?.limit?.(limit);
    const rows = await lean(limited ?? sorted ?? query);
    return Array.isArray(rows) ? rows : [];
  }

  updatePointGapLease(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
  ): Promise<unknown> {
    return Promise.resolve(this.leaseModel.updateOne?.(filter, update));
  }
}

export const QUEST_PROVISIONAL_SCORE_ENGINE_PROVIDER: Provider = {
  provide: QuestProvisionalScoreEnginePort,
  useClass: MongoQuestProvisionalScoreEngineAdapter,
};

/**
 * The transaction the positional constructor still owns: `projection.db`,
 * which is the connection the leaderboard spec and the service spec mock.
 * The callback receives the session itself so those specs still see it.
 */
export class ProjectionDbTransactions extends TransactionPort {
  constructor(
    private readonly db: { startSession: () => Promise<ClientSession> },
  ) {
    super();
  }

  async run<T>(fn: (tx: TransactionToken) => Promise<T>): Promise<T> {
    const session = await this.db.startSession();
    try {
      let result: T | undefined;
      await session.withTransaction(async () => {
        result = await fn(session as unknown as TransactionToken);
      });
      return result as T;
    } finally {
      await session.endSession();
    }
  }
}

function plain(doc: unknown): unknown {
  if (doc === null || doc === undefined) return null;
  const candidate = doc as { toObject?: () => unknown };
  if (typeof candidate.toObject === 'function') return candidate.toObject();
  return doc;
}
