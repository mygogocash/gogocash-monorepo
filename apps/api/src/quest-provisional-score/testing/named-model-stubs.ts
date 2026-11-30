import { Quest } from 'src/point/schemas/quest.schema';
import { User } from 'src/user/schemas/user.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';

import { QuestConversionScoreState } from '../schemas/quest-conversion-score-state.schema';
import { QuestProvisionalScoreJob } from '../schemas/quest-provisional-score-job.schema';
import { QuestProvisionalScoreLease } from '../schemas/quest-provisional-score-lease.schema';
import { QuestUserScoreProjection } from '../schemas/quest-user-score-projection.schema';

/**
 * Wiring stand-ins (#6403 Part 5): one per model, each answering every call
 * with its own model's name, so an adapter whose `@InjectModel` tokens were
 * crossed answers another model's name, and a spec can read which model
 * each port method reached. The specs register them under the model tokens.
 */

type Chain = PromiseLike<unknown> & {
  lean: () => Promise<unknown>;
  select: () => Chain;
  sort: () => Chain;
  limit: () => Chain;
};

/** A query: `lean()` answers the plain value, awaiting it answers the hydrated one. */
function chain(plain: unknown, hydrated: unknown): Chain {
  const query: Chain = {
    lean: () => Promise.resolve(plain),
    select: () => query,
    sort: () => query,
    limit: () => query,
    then: (resolve, reject) => Promise.resolve(hydrated).then(resolve, reject),
  };
  return query;
}

/** A hydrated document of the model: `toObject()` names it. */
const document = (name: string) => ({ toObject: () => ({ model: name }) });

export type NamedModel = ReturnType<typeof namedModel>;

export function namedModel(name: string) {
  return {
    modelName: name,
    findById: () => chain({ model: name }, document(name)),
    findOne: () => chain({ model: name }, document(name)),
    find: () => chain([{ model: name }], [document(name)]),
    aggregate: async () => [{ model: name }],
    distinct: async () => [{ model: name }],
    bulkWrite: async () => ({ model: name }),
    findOneAndUpdate: async () => document(name),
    updateOne: async () => ({ matchedCount: 1, model: name }),
  };
}

/** The models the board and queue adapters inject, and the users the board joins. */
export const SCORE_MODEL_NAMES = [
  Quest.name,
  Conversion.name,
  User.name,
  QuestUserScoreProjection.name,
  QuestProvisionalScoreJob.name,
  QuestProvisionalScoreLease.name,
  QuestConversionScoreState.name,
] as const;

/** A named stand-in for each model, by model name. */
export function namedModels(): Record<string, NamedModel> {
  return Object.fromEntries(
    SCORE_MODEL_NAMES.map((name) => [name, namedModel(name)]),
  );
}
