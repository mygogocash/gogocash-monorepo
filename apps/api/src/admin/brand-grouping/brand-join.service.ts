import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Types, type ClientSession } from 'mongoose';
import {
  ADMIN_V2_BRAND_JOIN_BAD_ID_MESSAGE,
  ADMIN_V2_BRAND_JOIN_BRAND_DELETED_MESSAGE,
  ADMIN_V2_BRAND_JOIN_BRAND_NOT_FOUND_MESSAGE,
  ADMIN_V2_BRAND_JOIN_CAMPAIGN_NOT_FOUND_MESSAGE,
  ADMIN_V2_BRAND_JOIN_CHANGED_MESSAGE,
  ADMIN_V2_BRAND_JOIN_DIFFERENT_BRANDS_MESSAGE,
  ADMIN_V2_BRAND_JOIN_NOT_FOUND_MESSAGE,
  ADMIN_V2_BRAND_JOIN_REPLAY_OUT_OF_SCOPE_MESSAGE,
  ADMIN_V2_BRAND_JOIN_REQUEST_REUSED_MESSAGE,
  ADMIN_V2_BRAND_JOIN_UNDO_MOVED_MESSAGE,
  ADMIN_V2_BRAND_JOIN_UNDO_STATE_CHANGED_MESSAGE,
  ADMIN_V2_BRAND_JOIN_WORLDWIDE_BRAND_FOR_COUNTRY_TEAM_MESSAGE,
  ADMIN_V2_BRAND_MATCH_ALREADY_ADDED_MESSAGE,
  adminV2BrandJoinBrandChangedMessage,
  adminV2BrandJoinBrandSwitchedOffMessage,
  adminV2BrandJoinCountryLeftOutMessage,
  adminV2BrandJoinCountryNotInCampaignMessage,
  adminV2BrandJoinUndoRoutedMessage,
  type AdminV2BrandJoin,
  type AdminV2BrandJoinRequest,
  type AdminV2BrandJoinResponse,
} from '@gogocash/contracts';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import { mongoSessionOf } from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { CategoryIntegrityService } from 'src/policy/category-integrity.service';

import type { AdminActor } from '../activity/admin-activity.actor';
import { AdminActivityService } from '../activity/admin-activity.service';
import {
  brandCountries,
  isWorldwideLink,
  linkCountries,
  partnerLabel,
  type ProgrammeOffer,
} from '../brand-pages/brand-page.util';
import {
  activityGeoMetadata,
  assertBrandMutable,
  assertInScope,
  assertOfferWritable,
  canMutateGlobalBrand,
  isHqCountrySet,
  tokensFromOffer,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import { runInOneUnitWithTx } from './brand-grouping.unit';
import {
  BRAND_JOIN_BRAND_NOT_FOUND,
  BRAND_JOIN_BRAND_SWITCHED_OFF,
  BRAND_JOIN_CAMPAIGN_NOT_FOUND,
  BRAND_JOIN_CHANGED,
  BRAND_JOIN_COUNTRY_LEFT_OUT,
  BRAND_JOIN_COUNTRY_NOT_IN_CAMPAIGN,
  BRAND_JOIN_DIFFERENT_BRANDS,
  BRAND_JOIN_LINK_HELD,
  BRAND_JOIN_NOT_FOUND,
  BRAND_JOIN_REPLAY_OUT_OF_SCOPE,
  BRAND_JOIN_REQUEST_REUSED,
  BRAND_JOIN_UNDO_CHANGED,
  BRAND_JOIN_WORLDWIDE_BRAND_FOR_COUNTRY_TEAM,
} from './brand-join.codes';
import {
  BrandJoinPort,
  type BrandRow,
  type JoinRow,
  type NewJoin,
} from './brand-join.port';
import type { BrandJoinProgramBefore } from './brand-join.schema';

/** A campaign or program row as the port answers it (its ids as text). */
type CampaignRow = ProgrammeOffer & {
  _id: string;
  source?: unknown;
  brand_id?: unknown;
  status?: unknown;
  disabled?: unknown;
};

/** A join record as the port answers it (its ids as text). */
type JoinRecord = JoinRow;

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function inABrand(row: { brand_id?: unknown }): boolean {
  return row.brand_id !== undefined && row.brand_id !== null;
}

/**
 * #3981: DELETE /brand/:id switches the brand off and keeps no switch-off
 * record; a brand that is only switched off keeps one (slices A and B).
 */
function isDeletedBrand(brand: BrandRow): boolean {
  return brand.disabled === true && !brand.switched_off;
}

/**
 * The countries the link works in, ISO-2, in tab order, exactly as the brand
 * match lists them (`from.countries`): a worldwide link brings every tab.
 */
function campaignCountries(row: CampaignRow): string[] {
  return brandCountries([
    { countries: linkCountries(row), is_worldwide: isWorldwideLink(row) },
  ]);
}

/** Same body, same hash: the picks' order does not count. */
function joinRequestHash(dto: AdminV2BrandJoinRequest): string {
  const picks = dto.picks
    .map((pick) => ({
      country: pick.country,
      brand_id: String(pick.brand_id).toLowerCase(),
    }))
    .sort((a, b) =>
      a.country < b.country ? -1 : a.country > b.country ? 1 : 0,
    );
  return createHash('sha256')
    .update(
      JSON.stringify({
        partner: dto.partner,
        campaign_id: String(Number(dto.campaign_id)),
        picks,
      }),
    )
    .digest('hex');
}

/**
 * #5486 slice C: one join attaches a partner link (our synced program row)
 * to the brand picked in each of its countries, with Undo, for Create
 * brand's boards 4C and 4F.
 *
 * Built on brand grouping's machinery (#2875): the same write unit
 * (`runInOneUnitWithTx`: one transaction once category integrity v2 is
 * active, compensated writes before that), the same conditional writes (the
 * program moves only while it is still as read; the brand is written so a
 * racing delete or switch-off conflicts), the same request-id replay on a
 * unique index, and the activity entry in the same unit (`appendRequired`).
 *
 * The join writes the program's `brand_id` only, as grouping moves a link.
 * Its record keeps the program's `status` and `disabled` as read, so Undo
 * puts the program back only while nothing has changed it since.
 *
 * It reads and writes offers, brands, brand routes and join records only
 * through `BrandJoinPort` (#6402 Part 38), with the unit's transaction token
 * on every call inside the unit (`null` before integrity v2).
 */
@Injectable()
export class BrandJoinService {
  constructor(
    private readonly port: BrandJoinPort,
    private readonly categoryIntegrity: CategoryIntegrityService,
    private readonly activity: AdminActivityService,
  ) {}

  async join(
    dto: AdminV2BrandJoinRequest,
    access: AdminGeoAccess,
    actor: AdminActor,
  ): Promise<AdminV2BrandJoinResponse> {
    // One program row holds one brand (founder, 4 Nov 2026).
    const brandIds = new Set(
      dto.picks.map((pick) => String(pick.brand_id).toLowerCase()),
    );
    if (brandIds.size !== 1) {
      throw new BadRequestException({
        code: BRAND_JOIN_DIFFERENT_BRANDS,
        message: ADMIN_V2_BRAND_JOIN_DIFFERENT_BRANDS_MESSAGE,
      });
    }
    const [brandIdText] = [...brandIds];
    if (!Types.ObjectId.isValid(brandIdText)) {
      throw new BadRequestException('picks.brand_id must be a mongodb id');
    }

    const payloadHash = joinRequestHash(dto);
    const prior = await this.findByRequest(dto.request_id);
    if (prior) return this.replay(prior, payloadHash, access);

    const rows = await this.campaignRows(dto);
    if (rows.length === 0) {
      throw new NotFoundException({
        code: BRAND_JOIN_CAMPAIGN_NOT_FOUND,
        message: ADMIN_V2_BRAND_JOIN_CAMPAIGN_NOT_FOUND_MESSAGE,
      });
    }
    // Every row of the campaign must lie inside the admin's markets (a
    // worldwide link needs head office or a region lead), as grouping asks
    // of each link it moves. The 403 names nothing.
    for (const row of rows) {
      assertOfferWritable(tokensFromOffer(row), access);
    }
    // Held: one of our brands holds a row of this campaign (the brand
    // match's `already_added`; Find says which).
    if (rows.some(inABrand)) {
      throw new ConflictException({
        code: BRAND_JOIN_LINK_HELD,
        message: ADMIN_V2_BRAND_MATCH_ALREADY_ADDED_MESSAGE,
      });
    }
    // The oldest row is the campaign Find and the brand match show.
    const [program, ...siblings] = rows;

    const countries = campaignCountries(program);
    for (const pick of dto.picks) {
      if (!countries.includes(pick.country)) {
        throw new BadRequestException({
          code: BRAND_JOIN_COUNTRY_NOT_IN_CAMPAIGN,
          message: adminV2BrandJoinCountryNotInCampaignMessage(pick.country),
        });
      }
    }
    const picked = new Set(dto.picks.map((pick) => pick.country));
    const leftOut = countries.filter((country) => !picked.has(country));
    if (leftOut.length > 0) {
      throw new BadRequestException({
        code: BRAND_JOIN_COUNTRY_LEFT_OUT,
        message: adminV2BrandJoinCountryLeftOutMessage(leftOut),
      });
    }
    assertInScope(countries, access.countrySet);

    const brand = await this.readBrand(brandIdText);
    if (!brand) {
      throw new NotFoundException({
        code: BRAND_JOIN_BRAND_NOT_FOUND,
        message: ADMIN_V2_BRAND_JOIN_BRAND_NOT_FOUND_MESSAGE,
      });
    }
    // The brand match lists worldwide brands to a country team, but only
    // head office and region leads change one: say so, with a code.
    if (brand.is_global === true && !canMutateGlobalBrand(access.scope.kind)) {
      throw new ForbiddenException({
        code: BRAND_JOIN_WORLDWIDE_BRAND_FOR_COUNTRY_TEAM,
        message: ADMIN_V2_BRAND_JOIN_WORLDWIDE_BRAND_FOR_COUNTRY_TEAM_MESSAGE,
      });
    }
    await this.assertBrandMutableBy(brand, access);
    if (isDeletedBrand(brand)) {
      throw new NotFoundException({
        code: BRAND_JOIN_BRAND_NOT_FOUND,
        message: ADMIN_V2_BRAND_JOIN_BRAND_DELETED_MESSAGE,
      });
    }
    const brandName = text(brand.brand_name);
    if (brand.disabled === true) {
      throw new ConflictException({
        code: BRAND_JOIN_BRAND_SWITCHED_OFF,
        message: adminV2BrandJoinBrandSwitchedOffMessage(brandName),
      });
    }

    const before: BrandJoinProgramBefore = {
      brand_id: null,
      status: typeof program.status === 'string' ? program.status : null,
      disabled: typeof program.disabled === 'boolean' ? program.disabled : null,
    };
    const record: NewJoin = {
      request_id: dto.request_id,
      payload_hash: payloadHash,
      partner: dto.partner,
      campaign_id: dto.campaign_id,
      program_id: program._id,
      brand_id: brand._id,
      brand_name: brandName,
      countries,
      program_before: before,
      status: 'joined',
      joined_by: { id: actor.id, label: actor.label },
      joined_at: new Date(),
    };
    const programName =
      text(program.offer_name) ||
      text(program.offer_name_display) ||
      String(program._id);

    try {
      const saved = await runInOneUnitWithTx(
        this.categoryIntegrity,
        async (tx, compensate) => {
          // The only field of ours the join writes. It matches only while
          // the program is in no brand and as it was read (status, switch,
          // countries and worldwide flag), so a racing join, Attach, grouping
          // or go-live makes this one fail, never both win, and a country
          // added meanwhile is never joined unpicked or unchecked.
          const claimed = await this.port.claimProgram(
            program._id,
            brand._id,
            {
              status: before.status,
              disabled: before.disabled,
              countries_iso: program.countries_iso,
              countries: program.countries,
              is_global: program.is_global,
            },
            tx,
          );
          if (!claimed) {
            throw new ConflictException({
              code: BRAND_JOIN_CHANGED,
              message: ADMIN_V2_BRAND_JOIN_CHANGED_MESSAGE,
            });
          }
          // Put back only the program as the join left it, so a later
          // failure never takes the brand off a program approved or switched
          // meanwhile. When it matches nothing the program stays in the
          // brand with no record; the unit logs that step by its ids (#5549).
          compensate(
            () =>
              this.port.unclaimProgram(program._id, brand._id, {
                status: before.status,
                disabled: before.disabled,
              }),
            `join ${String(program._id)} into brand ${String(brand._id)}`,
          );
          // Involve's legacy row of the same campaign (no source): no field of
          // ours changes, but a write that matches only while it is in no
          // brand makes a grouping or Attach of it that races this join
          // conflict, so this join does not split the campaign. Grouping and
          // Attach hold this program the same way (#5549,
          // `involve-duplicate.ts`), so the other ordering conflicts too.
          for (const sibling of siblings) {
            const held = await this.port.holdCampaignRow(sibling._id, tx);
            if (!held) {
              throw new ConflictException({
                code: BRAND_JOIN_CHANGED,
                message: ADMIN_V2_BRAND_JOIN_CHANGED_MESSAGE,
              });
            }
          }
          // The brand must still be there and on once the program points at
          // it. Writing it, not just reading it, makes a racing delete or
          // switch-off conflict with this transaction (as grouping, #3112).
          const kept = await this.port.touchLiveBrand(brand._id, tx);
          if (!kept) {
            throw new ConflictException({
              code: BRAND_JOIN_CHANGED,
              message: adminV2BrandJoinBrandChangedMessage(brandName),
            });
          }
          const joinId = await this.port.createJoin(record, tx);
          compensate(
            () => this.port.discardJoin(joinId),
            `join record ${joinId}`,
          );
          await this.activity.appendRequired(
            {
              actor_type: 'admin',
              actor_id: actor.id,
              actor_label: actor.label,
              action: 'brand.join.applied',
              entity_type: 'brand',
              entity_id: String(brand._id),
              summary: `Joined ${programName} (${partnerLabel(dto.partner)} ${dto.campaign_id}) to ${brandName} in ${countries.join(', ')}`,
              metadata: {
                ...activityGeoMetadata(countries, access),
                join_id: joinId,
                partner: dto.partner,
                campaign_id: dto.campaign_id,
                program_id: String(program._id),
                brand_id: String(brand._id),
                countries,
                program_before: { brand_id: null },
                program_after: { brand_id: String(brand._id) },
              },
            },
            this.sessionOf(tx),
          );
          return { ...record, _id: joinId } as JoinRecord;
        },
      );
      return { join: this.view(saved), replayed: false };
    } catch (error) {
      // Two joins with one request id at once (a double-submit or a retry):
      // whichever way the loser failed, it answers the winner.
      const winner = await this.findByRequest(dto.request_id);
      if (winner) return this.replay(winner, payloadHash, access);
      if (error instanceof DuplicateKeyError) {
        throw new ConflictException({
          code: BRAND_JOIN_CHANGED,
          message: ADMIN_V2_BRAND_JOIN_CHANGED_MESSAGE,
        });
      }
      throw error;
    }
  }

  async undo(
    id: string,
    access: AdminGeoAccess,
    actor: AdminActor,
  ): Promise<AdminV2BrandJoinResponse> {
    if (!Types.ObjectId.isValid(id)) {
      throw new BadRequestException(ADMIN_V2_BRAND_JOIN_BAD_ID_MESSAGE);
    }
    const record = await this.port.joinById(id);
    if (!record) {
      throw new NotFoundException({
        code: BRAND_JOIN_NOT_FOUND,
        message: ADMIN_V2_BRAND_JOIN_NOT_FOUND_MESSAGE,
      });
    }
    assertInScope(record.countries, access.countrySet);
    if (record.status === 'undone') {
      return { join: this.view(record), replayed: true };
    }
    // Undo changes the program and the brand again, so the admin must be
    // allowed to change both now, as the join required.
    const program = (await this.port.programById(
      record.program_id,
    )) as CampaignRow | null;
    if (!isHqCountrySet(access.countrySet)) {
      if (program) assertOfferWritable(tokensFromOffer(program), access);
      const brand = await this.readBrand(record.brand_id);
      if (brand) await this.assertBrandMutableBy(brand, access);
    }

    const before = record.program_before;
    try {
      const done = await runInOneUnitWithTx(
        this.categoryIntegrity,
        async (tx, compensate) => {
          // A route of the brand that sends customers to this program would
          // route to a link in no brand.
          const routed = await this.port.countRoutesToProgram(
            record.brand_id,
            record.program_id,
            tx,
          );
          if (routed > 0) {
            throw new ConflictException({
              code: BRAND_JOIN_UNDO_CHANGED,
              message: adminV2BrandJoinUndoRoutedMessage(record.brand_name),
            });
          }
          // Back to no brand, only while the program is still in this brand
          // and as the join left it: a program put live since would
          // otherwise be live with no brand. #5549: and only while its
          // countries and worldwide flag are as this Undo read them (the
          // admin's markets were checked on them), as the join compares.
          const released = await this.port.releaseProgram(
            record.program_id,
            record.brand_id,
            {
              status: before?.status,
              disabled: before?.disabled,
              countries_iso: program?.countries_iso,
              countries: program?.countries,
              is_global: program?.is_global,
            },
            tx,
          );
          if (!released) {
            const now = (await this.port.programState(
              record.program_id,
              tx,
            )) as CampaignRow | null;
            const moved =
              !now || String(now.brand_id ?? '') !== String(record.brand_id);
            throw new ConflictException({
              code: BRAND_JOIN_UNDO_CHANGED,
              message: moved
                ? ADMIN_V2_BRAND_JOIN_UNDO_MOVED_MESSAGE
                : ADMIN_V2_BRAND_JOIN_UNDO_STATE_CHANGED_MESSAGE,
            });
          }
          // #5549: one put-back for the program and the record, so the
          // record goes back to joined only when the program went back into
          // the brand. A program changed meanwhile stays out of it, and its
          // record stays undone, as the program is.
          let recordUndone = false;
          compensate(
            async () => {
              const back = await this.port.reclaimProgram(
                record.program_id,
                record.brand_id,
                { status: before?.status, disabled: before?.disabled },
              );
              if (back && recordUndone) {
                await this.port.reopenJoin(record._id);
              }
              return back;
            },
            `undo ${String(record._id)} of program ${String(record.program_id)}`,
          );
          const finished = await this.port.markJoinUndone(
            record._id,
            { id: actor.id, label: actor.label },
            new Date(),
            tx,
          );
          if (!finished) {
            throw new ConflictException('This join was already undone.');
          }
          recordUndone = true;
          await this.activity.appendRequired(
            {
              actor_type: 'admin',
              actor_id: actor.id,
              actor_label: actor.label,
              action: 'brand.join.undone',
              entity_type: 'brand',
              entity_id: String(record.brand_id),
              summary: `Undid the join of ${partnerLabel(record.partner)} ${record.campaign_id} to ${record.brand_name} in ${record.countries.join(', ')}`,
              metadata: {
                ...activityGeoMetadata(record.countries, access),
                join_id: String(record._id),
                partner: record.partner,
                campaign_id: record.campaign_id,
                program_id: String(record.program_id),
                brand_id: String(record.brand_id),
                countries: record.countries,
                // The undo turns the joined state back into the earlier one.
                program_before: { brand_id: String(record.brand_id) },
                program_after: { brand_id: null },
              },
            },
            this.sessionOf(tx),
          );
          return finished;
        },
      );
      return { join: this.view(done), replayed: false };
    } catch (error) {
      // A second Undo racing this one: answer the finished join instead.
      if (error instanceof ConflictException) {
        const now = await this.port.joinById(record._id);
        if (now?.status === 'undone') {
          return { join: this.view(now), replayed: true };
        }
      }
      throw error;
    }
  }

  /**
   * The partner's synced rows with this campaign id, oldest first: one by
   * the unique `{ source, offer_id }` index, or two for Involve when a
   * legacy row has no source (as Find and the brand match read Involve).
   */
  private async campaignRows(
    dto: AdminV2BrandJoinRequest,
  ): Promise<CampaignRow[]> {
    return (await this.port.campaignRows(
      dto.partner,
      Number(dto.campaign_id),
    )) as CampaignRow[];
  }

  private async readBrand(id: string): Promise<BrandRow | null> {
    return this.port.brandById(id);
  }

  /** Grouping's rule: the admin may change the brand (its links' countries). */
  private async assertBrandMutableBy(
    brand: BrandRow,
    access: AdminGeoAccess,
  ): Promise<void> {
    if (isHqCountrySet(access.countrySet)) return;
    const members = (await this.port.programsOfBrand(
      brand._id,
    )) as CampaignRow[];
    assertBrandMutable({
      isGlobal: brand.is_global === true,
      defaultCountry: text(brand.default_country) || undefined,
      variantTokens: members.flatMap((member) => tokensFromOffer(member)),
      access,
    });
  }

  private async findByRequest(requestId: string): Promise<JoinRecord | null> {
    return this.port.joinByRequest(requestId);
  }

  /**
   * The MongoDB session of the unit's transaction (undefined without one),
   * for the one caller that still takes a session: the admin activity row
   * (`AdminActivityService.appendRequired`, which the recorded specs hook by
   * name). Every other read and write goes through the port with the token.
   * This is the one reference to `mongoSessionOf` in this file, so it is the
   * one named exception the model-injection lint will need when the folder is
   * listed (#6402 Part 39; the admin activity module moves in Part 3).
   */
  private sessionOf(tx: TransactionToken | null): ClientSession | undefined {
    return tx ? mongoSessionOf(tx) : undefined;
  }

  /**
   * A finished join under this request id. Its answer names the brand, the
   * countries and the undo id, so it goes only to an admin whose markets
   * hold every country of the join. For the same body, the refusal carries
   * `BRAND_JOIN_REPLAY_OUT_OF_SCOPE` (#4336, the sibling of the member
   * merge's replay 403): the join ran, so the page must not read it as
   * "did not finish". It is the same answer whether or not the join was
   * undone since, so it says nothing of the record's status (review round 1
   * L4 on #5717). Another body under the id is not this join, so it keeps
   * the plain out-of-scope 403, as before.
   */
  private replay(
    prior: JoinRecord,
    payloadHash: string,
    access: AdminGeoAccess,
  ): AdminV2BrandJoinResponse {
    try {
      assertInScope(prior.countries ?? [], access.countrySet);
    } catch (error) {
      if (
        error instanceof ForbiddenException &&
        prior.payload_hash === payloadHash
      ) {
        throw new ForbiddenException({
          code: BRAND_JOIN_REPLAY_OUT_OF_SCOPE,
          message: ADMIN_V2_BRAND_JOIN_REPLAY_OUT_OF_SCOPE_MESSAGE,
        });
      }
      throw error;
    }
    if (prior.payload_hash !== payloadHash) {
      throw new ConflictException({
        code: BRAND_JOIN_REQUEST_REUSED,
        message: ADMIN_V2_BRAND_JOIN_REQUEST_REUSED_MESSAGE,
      });
    }
    return { join: this.view(prior), replayed: true };
  }

  private view(row: JoinRecord): AdminV2BrandJoin {
    return {
      undo_id: String(row._id),
      request_id: row.request_id,
      partner: row.partner,
      campaign_id: row.campaign_id,
      program_id: String(row.program_id),
      brand_id: String(row.brand_id),
      brand_name: row.brand_name,
      countries: [...(row.countries ?? [])],
      status: row.status,
      joined_at: new Date(row.joined_at).toISOString(),
      undone_at: row.undone_at ? new Date(row.undone_at).toISOString() : null,
    };
  }
}
