import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import { PartnerAppPort } from './partner-app.port';
import {
  canonicalizePartnerApp,
  MINIPAY_DRAFT_ACTIONS,
  MINIPAY_PARTNER_KEY,
  type PartnerAppConfig,
} from './partner-program.contract';
import {
  PartnerApp,
  PartnerAppDocument,
  type PartnerActionDoc,
} from './schemas/partner-app.schema';
import type {
  CreatePartnerAppDto,
  UpdatePartnerAppDto,
} from './dto/partner-app.dto';

/**
 * A partner-app view stripped to the shape callers can safely see. Kept
 * separate from `PartnerAppConfig` (the contract shape) because Mongo also
 * gives us `_id`, `createdAt`, `updatedAt`, `display_name`, `chain_config`,
 * and `ingest_limits`, and the admin UI wants those too.
 */
export interface PartnerAppSummary {
  partner_key: string;
  display_name: string;
  status: PartnerAppConfig['status'];
  identity: PartnerAppConfig['identity'];
  auth_mode: string;
  actions: PartnerAppConfig['actions'];
  deeplink_key: string;
  daily_point_cap: number | null;
  config_revision: number;
  chain_config: {
    chain_id: number;
    confirmations: number;
    token_allowlist: string[];
  } | null;
  ingest_limits: {
    max_batch: number;
    max_body_bytes: number;
    replay_window_hours: number;
  };
  created_at?: string;
  updated_at?: string;
}

function toSummary(doc: PartnerAppDocument | PartnerApp): PartnerAppSummary {
  // Accept either a hydrated document or a `.lean()` plain object. We only
  // read fields; the shape difference only bites at Mongoose-method access.
  const anyDoc = doc as unknown as Record<string, unknown> & PartnerApp;
  const raw = {
    partner_key: anyDoc.partner_key,
    status: anyDoc.status,
    actions: (anyDoc.actions ?? []) as PartnerActionDoc[],
    auth_mode: anyDoc.auth_mode,
    identity: anyDoc.identity,
    deeplink_key: anyDoc.deeplink_key,
    config_revision: anyDoc.config_revision ?? 0,
    daily_point_cap:
      anyDoc.daily_point_cap === undefined ? null : anyDoc.daily_point_cap,
  };
  // Re-canonicalize on read. If a hand-edited document violates the
  // contract, the API refuses to serve it rather than silently emitting a
  // shape the client cannot rely on.
  const canonical = canonicalizePartnerApp(raw);
  const chainConfig = anyDoc.chain_config;
  const ingestLimits = anyDoc.ingest_limits;
  const createdAt = anyDoc['createdAt'];
  const updatedAt = anyDoc['updatedAt'];
  return {
    partner_key: canonical.partner_key,
    display_name: (anyDoc.display_name as string) ?? canonical.partner_key,
    status: canonical.status,
    identity: canonical.identity,
    auth_mode: canonical.auth_mode,
    actions: canonical.actions,
    deeplink_key: canonical.deeplink_key,
    daily_point_cap: canonical.daily_point_cap,
    config_revision: canonical.config_revision,
    chain_config: chainConfig
      ? {
          chain_id: Number((chainConfig as { chain_id: number }).chain_id),
          confirmations: Number(
            (chainConfig as { confirmations: number }).confirmations ?? 1,
          ),
          token_allowlist: [
            ...((chainConfig as { token_allowlist?: string[] })
              .token_allowlist ?? []),
          ],
        }
      : null,
    ingest_limits: {
      max_batch: Number(
        (ingestLimits as { max_batch?: number } | undefined)?.max_batch ?? 100,
      ),
      max_body_bytes: Number(
        (ingestLimits as { max_body_bytes?: number } | undefined)
          ?.max_body_bytes ?? 262_144,
      ),
      replay_window_hours: Number(
        (ingestLimits as { replay_window_hours?: number } | undefined)
          ?.replay_window_hours ?? 24,
      ),
    },
    created_at: createdAt instanceof Date ? createdAt.toISOString() : undefined,
    updated_at: updatedAt instanceof Date ? updatedAt.toISOString() : undefined,
  };
}

@Injectable()
export class PartnerRegistryService {
  private readonly logger = new Logger(PartnerRegistryService.name);

  constructor(
    private readonly apps: PartnerAppPort,
    // Only `update` still uses the model: its load, change and save has no
    // call-for-call intent method (see the note on `update`).
    @InjectModel(PartnerApp.name)
    private readonly partnerModel: Model<PartnerAppDocument>,
  ) {}

  async list(): Promise<PartnerAppSummary[]> {
    const docs = await this.apps.list();
    return docs.map((d) => toSummary(d));
  }

  async getByKey(partnerKey: string): Promise<PartnerAppSummary> {
    const key = normalizeKey(partnerKey);
    const doc = await this.apps.findByKey(key);
    if (!doc) {
      throw new NotFoundException(`Partner "${key}" not found.`);
    }
    return toSummary(doc);
  }

  async create(dto: CreatePartnerAppDto): Promise<PartnerAppSummary> {
    const canonical = this.canonicalizeCreate(dto);
    const existing = await this.apps.findByKey(canonical.partner_key);
    if (existing) {
      throw new ConflictException(
        `Partner "${canonical.partner_key}" already exists.`,
      );
    }
    this.assertChainConfigMatchesActions(canonical, dto.chain_config ?? null);
    const created = await this.apps.insert({
      partner_key: canonical.partner_key,
      display_name: dto.display_name.trim() || canonical.partner_key,
      status: canonical.status,
      identity: canonical.identity,
      auth_mode: canonical.auth_mode,
      actions: canonical.actions,
      chain_config: dto.chain_config
        ? {
            chain_id: dto.chain_config.chain_id,
            confirmations: dto.chain_config.confirmations ?? 1,
            token_allowlist: dto.chain_config.token_allowlist ?? [],
          }
        : null,
      ingest_limits: {
        max_batch: dto.ingest_limits?.max_batch ?? 100,
        max_body_bytes: dto.ingest_limits?.max_body_bytes ?? 262_144,
        replay_window_hours: dto.ingest_limits?.replay_window_hours ?? 24,
      },
      deeplink_key: canonical.deeplink_key,
      daily_point_cap: canonical.daily_point_cap,
      config_revision: canonical.config_revision,
    });
    return toSummary(created);
  }

  async update(
    partnerKey: string,
    dto: UpdatePartnerAppDto,
  ): Promise<PartnerAppSummary> {
    const key = normalizeKey(partnerKey);
    // NOT moved behind `PartnerAppPort`: this is a load, change and save whose
    // `__v` guard depends on the data. Mongoose guards the save with `__v`
    // only when `actions` (an array) changed, so no single intent method
    // sends the same command. See the measurement of #6557 for the two
    // recorded commands.
    const doc = await this.partnerModel.findOne({ partner_key: key });
    if (!doc) {
      throw new NotFoundException(`Partner "${key}" not found.`);
    }

    // Rebuild the full canonical config from the incoming patch merged over
    // the current stored shape, then re-canonicalize. This makes the
    // contract's rules (rank_bearing requires chain_receipt, duplicate
    // action_key rejected, etc.) authoritative on every save, not just on
    // create.
    const nextRaw = {
      partner_key: key,
      status: dto.status ?? doc.status,
      auth_mode: (dto.auth_mode ?? doc.auth_mode ?? '').trim(),
      identity: dto.identity ?? doc.identity,
      deeplink_key: (dto.deeplink_key ?? doc.deeplink_key ?? '').trim(),
      config_revision: (doc.config_revision ?? 0) + 1,
      daily_point_cap:
        dto.daily_point_cap === undefined
          ? (doc.daily_point_cap ?? null)
          : dto.daily_point_cap,
      actions: dto.actions ?? doc.actions,
    };
    const canonical = canonicalizePartnerApp(nextRaw);

    const nextChainConfig =
      dto.chain_config === undefined
        ? doc.chain_config
          ? {
              chain_id: doc.chain_config.chain_id,
              confirmations: doc.chain_config.confirmations,
              token_allowlist: [...(doc.chain_config.token_allowlist ?? [])],
            }
          : null
        : dto.chain_config
          ? {
              chain_id: dto.chain_config.chain_id,
              confirmations: dto.chain_config.confirmations ?? 1,
              token_allowlist: dto.chain_config.token_allowlist ?? [],
            }
          : null;
    this.assertChainConfigMatchesActions(canonical, nextChainConfig);

    doc.status = canonical.status;
    if (dto.display_name !== undefined) {
      const trimmed = dto.display_name.trim();
      if (trimmed) doc.display_name = trimmed;
    }
    doc.identity = canonical.identity;
    doc.auth_mode = canonical.auth_mode;
    doc.actions = canonical.actions;
    doc.deeplink_key = canonical.deeplink_key;
    doc.daily_point_cap = canonical.daily_point_cap;
    doc.config_revision = canonical.config_revision;
    doc.chain_config = nextChainConfig;
    if (dto.ingest_limits) {
      doc.ingest_limits = {
        max_batch: dto.ingest_limits.max_batch ?? doc.ingest_limits.max_batch,
        max_body_bytes:
          dto.ingest_limits.max_body_bytes ?? doc.ingest_limits.max_body_bytes,
        replay_window_hours:
          dto.ingest_limits.replay_window_hours ??
          doc.ingest_limits.replay_window_hours,
      };
    }

    await doc.save();
    return toSummary(doc);
  }

  /**
   * Idempotent MiniPay draft seed. Calling this repeatedly is safe — the
   * partner_key upsert converges on the same shape every time. Existing
   * fields the operator has edited (display_name, chain_config,
   * ingest_limits, daily_point_cap) are preserved; only the seed-owned
   * fields (status, identity, actions, deeplink_key) are overwritten.
   *
   * Returns the resulting summary plus a boolean saying whether the doc was
   * newly created, so an admin call can render "seeded" vs "already exists".
   */
  async seedMiniPayDraft(): Promise<{
    partner: PartnerAppSummary;
    created: boolean;
  }> {
    const partnerKey = MINIPAY_PARTNER_KEY;
    const existing = await this.apps.findByKey(partnerKey);

    const seedRaw = {
      partner_key: partnerKey,
      status: 'draft' as const,
      auth_mode: 'hmac',
      identity: { primary: 'wallet_address' as const },
      deeplink_key: partnerKey,
      config_revision: 0,
      daily_point_cap: null,
      actions: MINIPAY_DRAFT_ACTIONS.map((a) => ({ ...a })),
    };
    const canonical = canonicalizePartnerApp(seedRaw);

    if (!existing) {
      const created = await this.apps.insert({
        partner_key: canonical.partner_key,
        display_name: 'MiniPay',
        status: canonical.status,
        identity: canonical.identity,
        auth_mode: canonical.auth_mode,
        actions: canonical.actions,
        chain_config: null,
        ingest_limits: {
          max_batch: 100,
          max_body_bytes: 262_144,
          replay_window_hours: 24,
        },
        deeplink_key: canonical.deeplink_key,
        daily_point_cap: canonical.daily_point_cap,
        config_revision: canonical.config_revision,
      });
      return { partner: toSummary(created), created: true };
    }

    // Idempotent update — reset the seed-owned fields, keep operator edits.
    const updated = await this.apps.overwriteSeedFields(partnerKey, {
      status: canonical.status,
      identity: canonical.identity,
      auth_mode: canonical.auth_mode,
      actions: canonical.actions as PartnerActionDoc[],
      deeplink_key: canonical.deeplink_key,
    });
    if (!updated) {
      // Should be unreachable because we just found `existing`, but a
      // concurrent delete could race us — fall back to a re-read rather
      // than throw an obscure Mongoose error.
      const reread = await this.apps.findByKey(partnerKey);
      if (!reread) {
        throw new NotFoundException(
          `Partner "${partnerKey}" disappeared during seed.`,
        );
      }
      return {
        partner: toSummary(reread),
        created: false,
      };
    }
    return { partner: toSummary(updated), created: false };
  }

  private canonicalizeCreate(dto: CreatePartnerAppDto): PartnerAppConfig {
    const raw = {
      partner_key: normalizeKey(dto.partner_key),
      status: dto.status ?? 'draft',
      auth_mode: (dto.auth_mode ?? 'hmac').trim(),
      identity: dto.identity,
      deeplink_key: dto.deeplink_key?.trim() || normalizeKey(dto.partner_key),
      config_revision: 0,
      daily_point_cap:
        dto.daily_point_cap === undefined ? null : dto.daily_point_cap,
      actions: dto.actions ?? [],
    };
    try {
      return canonicalizePartnerApp(raw);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Invalid partner app config';
      throw new BadRequestException(message);
    }
  }

  private assertChainConfigMatchesActions(
    canonical: PartnerAppConfig,
    chainConfig:
      | { chain_id: number; confirmations?: number; token_allowlist?: string[] }
      | null
      | undefined,
  ): void {
    const hasChainReceipt = canonical.actions.some(
      (a) => a.verification_mode === 'chain_receipt',
    );
    if (hasChainReceipt && !chainConfig) {
      throw new BadRequestException(
        'chain_config is required when any action uses verification_mode="chain_receipt".',
      );
    }
  }
}

function normalizeKey(partnerKey: unknown): string {
  const key =
    typeof partnerKey === 'string' ? partnerKey.trim().toLowerCase() : '';
  if (!key) {
    throw new BadRequestException('partner_key is required.');
  }
  return key;
}
