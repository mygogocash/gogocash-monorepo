import { Types } from 'mongoose';

import { MongoSupportInboxSendAdapter } from './support-inbox-send.mongo.adapter';
import { describeSupportInboxSendPortContract } from './support-inbox-send.port.contract';

/**
 * The same contract on the MongoDB adapter over an in-memory store, so CI
 * (which skips the replica-set spec) still runs it (#6468 Part 9a).
 * The store compares an ObjectId only to an equal ObjectId and a Date only
 * to an equal Date, and a missing field equals null. It reads `$eq`, `$ne`,
 * `$in`, `$nin` and `$exists` in a filter as MongoDB does, so a widened
 * clause matches the rows it would match on MongoDB, and it refuses any
 * other operator rather than match nothing. `$max` keeps the later Date. An
 * update answers `modifiedCount: 0` when no stored value changed. A second
 * insert of the same channel and provider message id throws code 11000.
 */

type Doc = Record<string, unknown>;

function same(left: unknown, right: unknown): boolean {
  if (left instanceof Types.ObjectId && right instanceof Types.ObjectId) {
    return left.equals(right);
  }
  if (left instanceof Date && right instanceof Date) {
    return left.getTime() === right.getTime();
  }
  if (right === null) return left === null || left === undefined;
  return left === right;
}

function isOperators(value: unknown): value is Doc {
  if (typeof value !== 'object' || value === null) return false;
  if (value instanceof Types.ObjectId || value instanceof Date) return false;
  const keys = Object.keys(value);
  return keys.length > 0 && keys.every((key) => key.startsWith('$'));
}

function fits(actual: unknown, expected: unknown): boolean {
  if (!isOperators(expected)) return same(actual, expected);
  return Object.entries(expected).every(([operator, argument]) => {
    switch (operator) {
      case '$eq':
        return same(actual, argument);
      case '$ne':
        return !same(actual, argument);
      case '$in':
        return (argument as unknown[]).some((item) => same(actual, item));
      case '$nin':
        return !(argument as unknown[]).some((item) => same(actual, item));
      case '$exists':
        return (actual !== undefined) === Boolean(argument);
      default:
        throw new Error(`the fake store does not read ${operator}`);
    }
  });
}

function matches(row: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([key, expected]) =>
    fits(row[key], expected),
  );
}

function later(current: unknown, next: unknown): unknown {
  if (current instanceof Date && next instanceof Date) {
    return next > current ? next : current;
  }
  return next;
}

/** Applies `$max` then `$set`; true when a stored value changed. */
function apply(row: Doc, update: Doc): boolean {
  let changed = false;
  const write = (key: string, value: unknown) => {
    if (!(key in row) || !same(row[key], value)) changed = true;
    row[key] = value;
  };
  for (const [key, value] of Object.entries((update.$max as Doc) ?? {})) {
    write(key, later(row[key], value));
  }
  for (const [key, value] of Object.entries((update.$set as Doc) ?? {})) {
    write(key, value);
  }
  return changed;
}

class Memory {
  threads: Doc[] = [];
  messages: Doc[] = [];

  reset(): void {
    this.threads = [];
    this.messages = [];
  }
}

function models(memory: Memory, broken: boolean) {
  const refuse = () => {
    throw new Error('the store is down');
  };
  return {
    threads: {
      updateOne: async (filter: Doc, update: Doc) => {
        if (broken) refuse();
        const row = memory.threads.find((item) => matches(item, filter));
        if (!row) return { matchedCount: 0, modifiedCount: 0 };
        return { matchedCount: 1, modifiedCount: apply(row, update) ? 1 : 0 };
      },
    },
    messages: {
      findOne: async (filter: Doc) => {
        if (broken) refuse();
        return memory.messages.find((item) => matches(item, filter)) ?? null;
      },
      create: async (doc: Doc) => {
        if (broken) refuse();
        const dup = memory.messages.some(
          (row) =>
            row.channel === doc.channel &&
            row.provider_message_id === doc.provider_message_id,
        );
        if (dup) {
          throw Object.assign(new Error('duplicate key'), { code: 11000 });
        }
        const row = {
          _id: new Types.ObjectId(),
          ...doc,
        };
        memory.messages.push(row);
        return row;
      },
      findOneAndUpdate: async (filter: Doc, update: Doc) => {
        if (broken) refuse();
        const row = memory.messages.find((item) => matches(item, filter));
        if (!row) return null;
        apply(row, update);
        return row;
      },
      updateOne: async (filter: Doc, update: Doc) => {
        if (broken) refuse();
        const row = memory.messages.find((item) => matches(item, filter));
        if (!row) return { matchedCount: 0, modifiedCount: 0 };
        return { matchedCount: 1, modifiedCount: apply(row, update) ? 1 : 0 };
      },
    },
  };
}

function copy(row: Doc): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (key === '__v') continue;
    if (value instanceof Types.ObjectId) out[key] = value.toHexString();
    else out[key] = value;
  }
  return out;
}

describeSupportInboxSendPortContract('the adapter over a fake store', () => {
  const memory = new Memory();
  const live = models(memory, false);
  const dead = models(memory, true);
  return {
    port: () =>
      new MongoSupportInboxSendAdapter(
        live.threads as never,
        live.messages as never,
      ),
    reset: async () => {
      memory.reset();
    },
    storeThread: async (row) => {
      memory.threads.push({
        _id: new Types.ObjectId(row._id),
        channel: row.channel,
        channel_user_id: row.channel_user_id,
        status: row.status,
        last_inbound_at: row.last_inbound_at,
        ...(row.last_message_at
          ? { last_message_at: row.last_message_at }
          : {}),
        ...(row.retain_until ? { retain_until: row.retain_until } : {}),
        ...(row.updatedAt ? { updatedAt: row.updatedAt } : {}),
      });
    },
    storeMessage: async (row) => {
      memory.messages.push({
        _id: new Types.ObjectId(row._id),
        thread_id: new Types.ObjectId(row.thread_id),
        channel: row.channel,
        provider_message_id: row.provider_message_id,
        direction: row.direction,
        body: row.body,
        ...(row.delivery_state ? { delivery_state: row.delivery_state } : {}),
        ...(row.provider_retry_key
          ? { provider_retry_key: row.provider_retry_key }
          : {}),
        ...(row.sent_by_admin_id !== undefined
          ? { sent_by_admin_id: row.sent_by_admin_id }
          : {}),
        ...(row.delivery_kind ? { delivery_kind: row.delivery_kind } : {}),
      });
    },
    storedThreads: async () => memory.threads.map(copy),
    storedMessages: async () => memory.messages.map(copy),
    brokenPort: () =>
      new MongoSupportInboxSendAdapter(
        dead.threads as never,
        dead.messages as never,
      ),
  };
});
