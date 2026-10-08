/**
 * Append-only Mongo erasure ledger for I9 (#3390; plan §11.2).
 *
 * Written after a successful Nest anonymize so every erasure during the
 * migration window survives a Postgres restore/re-seed. The sync-bridge
 * replay loads these rows into sync.erasure_ledger and re-applies them.
 * Value-free: stores user ObjectId and keyed HMACs only — never email/phone
 * plaintext. Failures are logged; they must not roll back the anonymize.
 */
import { createHmac } from 'node:crypto';

import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import {
  ErasureLedger,
  ErasureLedgerDocument,
} from './schemas/erasure-ledger.schema';

const SECRET_ENV = 'ERASURE_LEDGER_HMAC_SECRET';

function hmacContact(
  secret: string,
  value: string | null | undefined,
): Buffer | null {
  const normalised =
    typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (normalised === '') return null;
  return createHmac('sha256', secret).update(normalised, 'utf8').digest();
}

@Injectable()
export class ErasureLedgerRecorder {
  private readonly logger = new Logger(ErasureLedgerRecorder.name);

  constructor(
    @Optional()
    @InjectModel(ErasureLedger.name)
    private readonly model?: Model<ErasureLedgerDocument>,
  ) {}

  /**
   * Record one erasure. No-ops when the model is unbound (tests) or the
   * HMAC secret is missing. Never throws to the purge path.
   */
  async recordAccountErasure(input: {
    userId: Types.ObjectId | string;
    email?: string | null;
    mobile?: string | null;
    erasedAt: Date;
  }): Promise<'inserted' | 'exists' | 'skipped'> {
    if (!this.model) return 'skipped';
    const secret = process.env[SECRET_ENV]?.trim() ?? '';
    if (secret.length < 32) {
      this.logger.warn(
        'erasure ledger skipped: ERASURE_LEDGER_HMAC_SECRET missing or short',
      );
      return 'skipped';
    }
    const userId =
      typeof input.userId === 'string'
        ? new Types.ObjectId(input.userId)
        : input.userId;
    try {
      const result = await this.model.updateOne(
        { user_id: userId, erased_at: input.erasedAt },
        {
          $setOnInsert: {
            user_id: userId,
            email_hmac: hmacContact(secret, input.email),
            phone_hmac: hmacContact(secret, input.mobile),
            erased_at: input.erasedAt,
            stores_completed: ['mongo'],
            recorded_at: new Date(),
          },
        },
        { upsert: true },
      );
      return (result.upsertedCount ?? 0) === 1 ? 'inserted' : 'exists';
    } catch (error) {
      this.logger.error(
        `erasure ledger append failed for user ${String(userId)} — I9 replay may miss this subject until backfilled`,
        error instanceof Error ? error.stack : String(error),
      );
      return 'skipped';
    }
  }
}
