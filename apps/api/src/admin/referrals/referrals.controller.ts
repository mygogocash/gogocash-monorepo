import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Post,
  Optional,
  Param,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { RolesGuard } from '../roles.guard';
import { Roles } from '../roles.decorator';
import { AdminScopeService } from '../scope/admin-scope.service';
import { requireAdminActor } from '../activity/admin-activity.actor';
import { AdminActivityService } from '../activity/admin-activity.service';
import { recordAdminRead } from '../activity/admin-activity-read';
import { requireObjectIdHex } from 'src/common/mongo-query';
import { RateLimit } from 'src/auth/rate-limit.decorator';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { ADMIN_V2_INVITE_CODE_JOURNEYS_READ_ACTION } from '@gogocash/contracts';
import { ReferralsService } from './referrals.service';
import {
  InviteCodeJourneysQueryDto,
  ReferralInsightsQueryDto,
  ReferralPayoutListQueryDto,
  ReferralQueryDto,
  ReferralUnpaidQueryDto,
  ReferralUserQueryDto,
} from './dto/referral.dto';
import {
  DecideReferralClaimDto,
  ReferralClaimQueueDto,
} from './dto/referral-claim.dto';

@ApiTags('Admin Referrals')
@Controller('admin')
@UseGuards(AuthAdminGuard, RolesGuard)
@ApiSecurity('access-token')
@ApiBearerAuth()
export class ReferralsController {
  constructor(
    private readonly referralsService: ReferralsService,
    private readonly adminActivity: AdminActivityService,
    @Optional() private readonly adminScope?: AdminScopeService,
  ) {}

  /*
   * #5291: the admin's scope for each route here. Without the scope service
   * the request is refused, as the payout counts and the invite code search
   * below already are, and nothing is read or decided as head office.
   */
  private resolveAccess(req?: Request) {
    if (!this.adminScope) {
      throw new ForbiddenException('Referrals are unavailable right now.');
    }
    return this.adminScope.resolveFromRequest(req ?? {});
  }

  /**
   * #4703: referred members' and their inviters' emails, up to 100 a page, to
   * the viewer tier. GET /user's rate limit, and each read writes one admin
   * access-log entry (the count, page and member ids; never the search). The
   * ids name the members on the page, then their inviters (`referred_by`).
   * If that write fails, the read fails.
   */
  @Roles('viewer')
  @UseGuards(RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 60 })
  @Get('referrals')
  async findAll(@Query() query: ReferralQueryDto, @Req() req?: Request) {
    const result = await this.referralsService.findAll(
      query,
      await this.resolveAccess(req),
    );
    const members = result.data.map((row) => ({ _id: row._id }));
    const inviters = result.data.map((row) => ({ _id: row.referred_by }));
    await recordAdminRead(this.adminActivity, req, {
      action: 'referral.list_viewed',
      entity_type: 'referral',
      summary: 'Viewed referral list',
      search: query.search,
      result: { data: [...members, ...inviters], pagination: result.meta },
    });
    return result;
  }

  /*
   * The payout ledger: every referral bonus actually paid. Read-only, so
   * `viewer` — the same bar as the receipt it opens from, and the same money it
   * describes. Thailand-only, enforced in the service.
   *
   * #4195 BE-30b: `state` keeps one frame's rows, paid or waiting-or-voided
   * (`ReferralPayoutListQueryDto`).
   */
  @Roles('viewer')
  @Get('referral-payouts')
  async listPayouts(
    @Query() query: ReferralPayoutListQueryDto,
    @Req() req?: Request,
  ) {
    return this.referralsService.listPayouts(
      query,
      await this.resolveAccess(req),
    );
  }

  /*
   * #4361 (BE-02, page 13): the Paid and Not paid frames above that ledger,
   * for its own query (paging ignored): how many of its rows read paid, how
   * many do not, and the paid total in THB. The ledger's bar, `viewer`, and
   * Thailand-only in the service like the ledger. Stricter than the ledger in
   * two ways: a session with no admin identity is refused first, and without
   * the scope service nothing is counted as head office.
   *
   * #4195 BE-30b: it takes the ledger's own query, `state` included, and the
   * service ignores `state`, so picking a frame never zeroes the other.
   */
  @Roles('viewer')
  @Get('referral-payouts/summary')
  async listPayoutsSummary(
    @Query() query: ReferralPayoutListQueryDto,
    @Req() req: Request,
  ) {
    requireAdminActor(req);
    if (!this.adminScope) {
      throw new ForbiddenException(
        'The referral payout summary is unavailable right now.',
      );
    }
    return this.referralsService.referralPayoutsSummary(
      query,
      await this.adminScope.resolveFromRequest(req),
    );
  }

  /*
   * The other half of that ledger: every bonus owed and NOT paid.
   *
   * The paid list alone cannot answer the question support is actually asked.
   * An inviter who writes in saying "I got nothing" is not on it, so the honest
   * answer and "you earned nothing" look identical.
   *
   * Read-only, so `viewer` — the same bar as the paid side, and the same money.
   * Thailand-only, enforced in the service.
   *
   * #4195 BE-30: `reason` keeps one "why not paid" reason in the list and its
   * totals (`ReferralUnpaidQueryDto`). `referral-payouts` above keeps its own
   * DTO, so it still refuses `reason`.
   */
  @Roles('viewer')
  @Get('referral-unpaid')
  async listUnpaid(
    @Query() query: ReferralUnpaidQueryDto,
    @Req() req?: Request,
  ) {
    return this.referralsService.listUnpaid(
      query,
      await this.resolveAccess(req),
    );
  }

  /*
   * The five figures above the Referral page: who is inviting, how many friends
   * joined, how many of them went on to shop, and what that has cost (#2609).
   *
   * Read-only, so `viewer` — the same bar as everything else on this
   * controller. Thailand-only, enforced in the service.
   */
  @Roles('viewer')
  @Get('referral-insights')
  async getInsights(
    @Query() query: ReferralInsightsQueryDto,
    @Req() req?: Request,
  ) {
    return this.referralsService.getInsights(
      query,
      await this.resolveAccess(req),
    );
  }

  /*
   * The invite funnel: where an invited friend stops (B4).
   *
   * Four answers in one payload — the steps and the loss between them, the same
   * split by device, the codes losing people between "opened" and "saw who
   * invited them", and what we are still holding. The screen asks them
   * together, and a page firing four requests would render four times in four
   * states.
   *
   * Read-only, so `viewer` — the same bar as everything else on this
   * controller. Thailand-only, enforced in the service.
   *
   * Recording is always on since #3101, so a zero here means nobody opened an
   * invite link in the range, not that recording was switched off.
   */
  @Roles('viewer')
  @Get('referral-funnel')
  async getFunnel(
    @Query() query: ReferralInsightsQueryDto,
    @Req() req?: Request,
  ) {
    return this.referralsService.getFunnel(
      query,
      await this.resolveAccess(req),
    );
  }

  /*
   * #4971 (BE-19, page 46 board 1B): search one invite code and read the
   * journeys of the friends who opened it before joining (founder decision,
   * 1 Nov 2026: joined friends only). Opened is not credited: the friend's
   * inviter may be someone else. Thailand only, enforced in the service, like
   * the funnel above.
   *
   * It names members, so it takes GET /admin/referrals' protections: its rate
   * limit, and one admin access-log entry per search holding the count, the
   * friends shown and the inviter searched, never the code typed. If that
   * write fails, the search fails. Stricter than the funnel in two ways: a
   * session with no admin identity is refused first, and without the scope
   * service nothing is read as head office.
   */
  @Roles('viewer')
  @UseGuards(RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 60 })
  @Get('referral-funnel/journeys')
  async getInviteCodeJourneys(
    @Query() query: InviteCodeJourneysQueryDto,
    @Req() req: Request,
  ) {
    requireAdminActor(req);
    if (!this.adminScope) {
      throw new ForbiddenException(
        'The invite code search is unavailable right now.',
      );
    }
    const { answer, inviterId } =
      await this.referralsService.getInviteCodeJourneys(
        query,
        await this.adminScope.resolveFromRequest(req),
      );
    // The friends shown, then the inviter whose invite was searched (as GET
    // /admin/referrals names its inviters), so a request from either can be
    // answered from this log. The inviter is named even when nobody is listed.
    const friends = answer.journeys.map((journey) => ({
      _id: journey.friend_id,
    }));
    await recordAdminRead(this.adminActivity, req, {
      action: ADMIN_V2_INVITE_CODE_JOURNEYS_READ_ACTION,
      entity_type: 'referral',
      summary: 'Searched an invite code',
      search: query.code,
      result: {
        data: inviterId ? [...friends, { _id: inviterId }] : friends,
        pagination: { total: answer.total },
      },
    });
    return answer;
  }

  /*
   * The Referrals tab on one member's own profile: who invited them, their own
   * invite code, and every friend they invited.
   *
   * Read-only, so `viewer` — the same bar as the list it mirrors. Declared
   * ahead of the `:id` routes below and with a literal second segment, so a
   * member id can never be read as the word "user". It also takes the friends
   * filters board 8A draws (#4067), the Conversions band and the join days,
   * which the main list above does not.
   */
  @Roles('viewer')
  @Get('referrals/user/:userId')
  async getUserSummary(
    @Param('userId') userId: string,
    @Query() query: ReferralUserQueryDto,
    @Req() req?: Request,
  ) {
    return this.referralsService.getUserSummary(
      userId,
      query,
      await this.resolveAccess(req),
    );
  }

  /*
   * The missing-inviter claim queue (A3).
   *
   * Read-only, so `viewer` — the same bar as every other read here. It names
   * both members because an operator cannot judge a claim without them, and it
   * says nothing about what either of them earns.
   */
  @Roles('viewer')
  @Get('referral-claims')
  async listReferralClaims(
    @Query() query: ReferralClaimQueueDto,
    @Req() req?: Request,
  ) {
    return this.referralsService.listReferralClaims(
      query,
      await this.resolveAccess(req),
    );
  }

  /*
   * Settling one claim — the only route on this controller above `viewer`.
   *
   * `approver`, because everything else here reads and this one changes who a
   * member's future bonuses belong to — the same bar the other money decisions
   * on this panel sit behind. It still pays nobody: approval writes
   * `User.referred_by`, which is the field the bonus engine reads at conversion
   * time, so the inviter earns from the friend's NEXT approved conversion.
   * Settled purchases are not reopened.
   *
   * The deciding operator comes from their own session, never from the body:
   * this is the audit trail for that change.
   */
  @Roles('approver')
  @Post('referral-claims/:claimId/decide')
  async decideReferralClaim(
    @Param('claimId') claimId: string,
    @Body() body: DecideReferralClaimDto,
    @Req() req?: Request,
  ) {
    const operator = req?.['user'] as { sub?: string } | undefined;
    return this.referralsService.decideReferralClaim(
      claimId,
      {
        adminId: typeof operator?.sub === 'string' ? operator.sub : '',
        approve: body?.approve === true,
        friendId: body?.friend_id ?? null,
        reason: body?.reason ?? null,
      },
      await this.resolveAccess(req),
    );
  }

  /*
   * How one invited friend got here (A2).
   *
   * The companion to the receipt below it: that one answers what this friend
   * earned, this one answers how they arrived. Declared with a literal second
   * segment for the same reason as the routes above — a member id can never be
   * read as the word "journey".
   *
   * Read-only, so `viewer` — the same bar as the receipt it opens beside, and
   * it names no one the receipt does not already name.
   *
   * #5392: it reads one member, so each read writes one admin access-log
   * entry, the way GET /admin/referrals logs its page. The entry names the
   * friend by the id as stored, and nothing read about them: not the invite
   * code, the device or a time. A session with no admin identity is refused
   * before anything is read, and if the entry cannot be written, the read
   * fails. A refused read writes nothing.
   */
  @Roles('viewer')
  @Get('referrals/:friendId/journey')
  async getFriendJourney(
    @Param('friendId') friendId: string,
    @Req() req?: Request,
  ) {
    requireAdminActor(req);
    const answer = await this.referralsService.getFriendJourney(
      friendId,
      await this.resolveAccess(req),
    );
    // The id the service read, so a capitalised link logs the stored id.
    const friend = requireObjectIdHex(friendId, 'friend id');
    await recordAdminRead(this.adminActivity, req, {
      action: 'referral.friend_journey_viewed',
      entity_type: 'referral',
      entity_id: friend,
      summary: "Viewed an invited friend's journey",
      result: { data: [{ _id: friend }] },
    });
    return answer;
  }

  /*
   * The receipt behind one row: why this friend earned their inviter what the
   * table says. Read-only, so `viewer` — the same bar as the list it opens
   * from; an operator who can see the total can see the lines that made it.
   */
  @Roles('viewer')
  @Get('referrals/:friendId/receipt')
  async getReceipt(@Param('friendId') friendId: string, @Req() req?: Request) {
    return this.referralsService.getReceipt(
      friendId,
      await this.resolveAccess(req),
    );
  }
}
