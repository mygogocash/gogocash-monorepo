import {
  ConflictException,
  Controller,
  Get,
  Optional,
  Post,
  Body,
  Patch,
  Param,
  Query,
  Delete,
  Headers,
  UseGuards,
  Req,
} from '@nestjs/common';
import { BALANCE_READ_FX, WithdrawService } from './withdraw.service';
import {
  CreateManualWithdrawRequestDto,
  CreateWithdrawDto,
  GETSignDTO,
  GetWithdrawTransactionsDTO,
  MarkWithdrawPaidDto,
  LookupWithdrawFeeCouponDto,
  PreviewWithdrawFeeDto,
  RequestCreateRewardList,
} from './dto/create-withdraw.dto';
import { CreateWithdrawMethod } from './dto/update-withdraw.dto';
import { CorrectWithdrawPayoutDetailsDto } from './dto/correct-withdraw-payout-details.dto';
import {
  DeleteWithdrawUserDataDto,
  SendUserContactOtpDto,
  UpdateWithdrawUserDto,
  VerifyUserContactOtpDto,
} from './dto/user-contact-otp.dto';
import { UserContactOtpService } from './user-contact-otp.service';
import { AdminMemberErasureService } from './admin-member-erasure.service';
import {
  ApiBearerAuth,
  ApiBody,
  ApiHeader,
  ApiQuery,
  ApiSecurity,
} from '@nestjs/swagger';
import { Request } from 'express';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { TermsAccess } from 'src/legal-documents/terms-access.decorator';
import {
  AdminReadOperation,
  AuthAdminGuard,
} from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { Roles } from 'src/admin/roles.decorator';
import { RequirePermission } from 'src/admin/permissions.decorator';
import { MoneyApproval } from 'src/admin/money-approval';
import {
  requireAdminActor,
  requireMoneyApprovalActor,
} from 'src/admin/activity/admin-activity.actor';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { recordAdminRead } from 'src/admin/activity/admin-activity-read';
import { RequestCreateConversionReward } from 'src/user/dto/create-conversion-reward.dto';
import { RequestDistributeQuestRank } from 'src/user/dto/distribute-quest-rank.dto';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { RateLimit } from 'src/auth/rate-limit.decorator';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';
import { HQ_ACCESS } from 'src/admin/scope/admin-geo-scope';
import { PlayIntegrityGuard } from 'src/play-integrity/play-integrity.guard';
import { PlayIntegrityAction } from 'src/play-integrity/play-integrity-action.decorator';
import {
  toMemberCheckWithdraw,
  toMemberListCheck,
  toMemberWithdrawCommand,
  toMemberWithdrawDetail,
  toMemberWithdrawPage,
} from './member-withdraw';
import { withPaidOnlyNotice } from './paid-only-notice';

const ADMIN_ACTOR_PRECONDITION_FAILED = 'ADMIN_ACTOR_PRECONDITION_FAILED';

function assertExpectedAdminActor(
  expectedActorIdRaw: string | undefined,
  authenticatedActorId: string,
): void {
  const expectedActorId = String(expectedActorIdRaw ?? '').trim();
  if (
    !expectedActorId ||
    expectedActorId.length > 128 ||
    expectedActorId !== authenticatedActorId
  ) {
    throw new ConflictException({
      code: ADMIN_ACTOR_PRECONDITION_FAILED,
      message:
        'The signed-in admin changed after this reward was reviewed. Review it again before submitting.',
    });
  }
}

@Controller('withdraw')
@TermsAccess('essential')
export class WithdrawController {
  constructor(
    private readonly withdrawService: WithdrawService,
    private readonly userContactOtpService: UserContactOtpService,
    private readonly adminActivity: AdminActivityService,
    private readonly adminMemberErasure: AdminMemberErasureService,
    @Optional() private readonly adminScope?: AdminScopeService,
  ) {}

  private resolveAccess(req?: Request) {
    return this.adminScope
      ? this.adminScope.resolveFromRequest(req ?? {})
      : Promise.resolve(HQ_ACCESS);
  }

  // #424 — admin withdraw-detail contact OTP (was mock-only → Cannot POST on beta).
  //
  // These three are ONE flow: send OTP → verify OTP → rewrite the customer's
  // email/mobile. The OTP is delivered to the *new* address, so it does not
  // constrain an admin who supplied that address — the flow is an
  // account-takeover primitive, and takeover leads straight to the withdraw
  // path. They therefore share one tier: splitting them would leave a role that
  // can start the flow but not finish it, which is worse than either bound.
  @UseGuards(AuthAdminGuard, RolesGuard, RateLimitGuard)
  @Roles('approver')
  @RequirePermission('withdraw:approve')
  @RateLimit({ windowMs: 60_000, max: 5 })
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiBody({ type: SendUserContactOtpDto })
  @Post('send-user-contact-otp')
  async sendUserContactOtp(
    @Body() body: SendUserContactOtpDto,
    @Req() req: Request,
  ) {
    return this.userContactOtpService.sendOtp(
      body,
      await this.resolveAccess(req),
    );
  }

  @UseGuards(AuthAdminGuard, RolesGuard, RateLimitGuard)
  @Roles('approver')
  @RequirePermission('withdraw:approve')
  @RateLimit({ windowMs: 60_000, max: 10 })
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiBody({ type: VerifyUserContactOtpDto })
  @Post('verify-user-contact-otp')
  async verifyUserContactOtp(
    @Body() body: VerifyUserContactOtpDto,
    @Req() req: Request,
  ) {
    return this.userContactOtpService.verifyOtp(
      body,
      await this.resolveAccess(req),
    );
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @Roles('approver')
  @RequirePermission('withdraw:approve')
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiBody({ type: UpdateWithdrawUserDto })
  @Post('update-withdraw-user')
  async updateWithdrawUser(
    @Body() body: UpdateWithdrawUserDto,
    @Req() req: Request,
  ) {
    return this.userContactOtpService.updateWithdrawUser(
      body,
      await this.resolveAccess(req),
      // The admin's email, so nobody edits their own member account (#3113).
      requireMoneyApprovalActor(req),
    );
  }

  // #4066 (D20, decided 25 Oct 2026): the admin "Delete personal data"
  // action starts the member flow's own account deletion: the same 30-day
  // schedule, after which the nightly purge anonymizes the account and keeps
  // its money records. Super Admin only; the request and its activity event
  // are written in one transaction. The classic member page calls this path
  // (apps/admin/src/lib/api/withdrawUserContactApi.ts).
  @UseGuards(AuthAdminGuard, RolesGuard)
  @Roles('superadmin')
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiBody({ type: DeleteWithdrawUserDataDto })
  @Post('delete-user-data')
  async deleteUserData(
    @Body() body: DeleteWithdrawUserDataDto,
    @Req() req: Request,
  ) {
    return this.adminMemberErasure.scheduleErasure(
      body.userId,
      requireAdminActor(req),
      await this.resolveAccess(req),
    );
  }

  // Play Integrity v1: PlayIntegrityGuard runs LAST on every customer money
  // route — after authentication, so a nonce is only ever consumed for a
  // signed-in member. It is a no-op while PLAY_INTEGRITY_MODE is unset/off.
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, PlayIntegrityGuard)
  @PlayIntegrityAction('withdraw.signature')
  @ApiBody({ type: GETSignDTO })
  @ApiSecurity('access-token') // Apply the security scheme defined globally
  @ApiBearerAuth() // This directly applies Bearer authentication
  @Post('signature')
  getSign(@Req() req: Request, @Body() createWithdrawDto: GETSignDTO) {
    const user = req['user'] as { sub?: string } | undefined;
    return this.withdrawService.getSign(createWithdrawDto, user?.sub);
  }

  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard)
  @ApiSecurity('access-token') // Apply the security scheme defined globally
  @ApiBearerAuth() // This directly applies Bearer authentication
  @Post('check')
  async checkWithdraw(@Req() req: Request) {
    const user = req['user'] as any;
    const id = user?.sub;
    // #3928 — a balance read: answer from the rate table we have rather than
    // wait on the FX site. `undefined` keeps the default (unscoped) access.
    // #3130: the member gets only six identity fields per row (no postback,
    // staff note or joined offer document).
    // #3107: while the paid-only cut-over is announced, the answer also
    // carries it, so the wallet and withdraw screens can show the notice.
    return withPaidOnlyNotice(
      toMemberCheckWithdraw(
        await this.withdrawService.checkWithdraw(
          id,
          undefined,
          BALANCE_READ_FX,
        ),
      ),
    );
  }

  // POST that only reads: a body-carrying lookup of one user's withdraw
  // eligibility. `viewer` is the honest tier — declaring it is what stops
  // RolesGuard failing open, not a restriction change.
  @UseGuards(AuthAdminGuard, RolesGuard)
  @Roles('viewer')
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @AdminReadOperation()
  @Post('check-admin/:userId')
  async checkWithdrawGGCAdmin(
    @Req() req: Request,
    @Param('userId') userId: string,
  ) {
    const result = await this.withdrawService.checkWithdraw(
      userId,
      await this.resolveAccess(req),
      BALANCE_READ_FX,
    );
    await recordAdminRead(this.adminActivity, req, {
      action: 'withdraw.user_summary_viewed',
      entity_type: 'user',
      entity_id: userId,
      summary: 'Viewed customer withdrawal eligibility',
      result,
    });
    return result;
  }

  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard)
  @ApiSecurity('access-token') // Apply the security scheme defined globally
  @ApiBearerAuth() // This directly applies Bearer authentication
  @Post('list-check')
  async listCheckWithdraw(@Req() req: Request) {
    const user = req['user'] as any;
    const id = user?.sub;
    // The admin route's computation, with the member's status words (#3095,
    // owner rule D1): a hold the team can still release is sent as pending.
    // The member gets the withdraw rows through the allowlist
    // (`member-withdraw.ts`). Amounts are passed through untouched.
    return toMemberListCheck(
      await this.withdrawService.listCheckWithdrawNew(
        id,
        undefined,
        BALANCE_READ_FX,
        { memberStatusWords: true },
      ),
    );
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @Roles('viewer')
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Post('list-check-admin/:userId')
  async listCheckWithdrawAdmin(
    @Req() req: Request,
    @Param('userId') userId: string,
  ) {
    const result = await this.withdrawService.listCheckWithdrawNew(
      userId,
      await this.resolveAccess(req),
      BALANCE_READ_FX,
      // #3483: reward rows labelled for the member page (admin only).
      { adminRewardRows: true },
    );
    await recordAdminRead(this.adminActivity, req, {
      action: 'withdraw.user_summary_viewed',
      entity_type: 'user',
      entity_id: userId,
      summary: 'Viewed customer withdrawal summary',
      result,
    });
    return result;
  }

  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard)
  @ApiSecurity('access-token') // Apply the security scheme defined globally
  @ApiBearerAuth() // This directly applies Bearer authentication
  @Post('check-my-cashback')
  checkWithdrawMyCashback(@Req() req: Request) {
    const user = req['user'] as any;
    const id = user?.sub;
    return this.withdrawService.checkWithdrawMyCashback(
      id,
      undefined,
      undefined,
      BALANCE_READ_FX,
    );
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @Roles('viewer')
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @AdminReadOperation()
  @Post('check-my-cashback-admin/:userId')
  async checkWithdrawMyCashbackAdmin(
    @Req() req: Request,
    @Param('userId') userId: string,
  ) {
    const result = await this.withdrawService.checkWithdrawMyCashback(
      userId,
      undefined,
      await this.resolveAccess(req),
      BALANCE_READ_FX,
    );
    await recordAdminRead(this.adminActivity, req, {
      action: 'withdraw.user_summary_viewed',
      entity_type: 'user',
      entity_id: userId,
      summary: 'Viewed customer MyCashback withdrawal check',
      result,
    });
    return result;
  }

  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, PlayIntegrityGuard)
  @PlayIntegrityAction('withdraw.create')
  @ApiBody({ type: CreateWithdrawDto })
  @ApiSecurity('access-token') // Apply the security scheme defined globally
  @ApiBearerAuth() // This directly applies Bearer authentication
  @Post()
  async create(
    @Req() req: Request,
    @Body() createWithdrawDto: CreateWithdrawDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    const user = req['user'] as any;
    const id = user?.sub;
    // Analytics: withdraw_requested emits from WithdrawService.create after
    // the reservation commits (covers request-manual + avoids double-emit).
    return toMemberWithdrawCommand(
      await this.withdrawService.create(createWithdrawDto, id, idempotencyKey),
    );
  }

  /**
   * MiniPay manual withdraw request. Stores a `withdraw_mode: "manual"`
   * record in `pending`; admin fulfils externally and flips to `paid` via
   * `PATCH /withdraw/:id/mark-paid`. USDT, USDC, or cUSD on Celo.
   */
  // tokenOptional: this route has two clients. The native Android app uses it
  // in stablecoin markets and sends a token when it can get one, so enforce
  // judges every token presented here. The MiniPay web client shares the route
  // and cannot produce a token, and the API cannot tell the two apart, so
  // require cannot demand a token on this route: a request with none is still
  // allowed (recorded as "missing") in every mode.
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, PlayIntegrityGuard)
  @PlayIntegrityAction('withdraw.manual', { tokenOptional: true })
  @ApiBody({ type: CreateManualWithdrawRequestDto })
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description:
      'Stable command key; identical retries return the first record',
  })
  @Post('request-manual')
  async createManualRequest(
    @Req() req: Request,
    @Body() body: CreateManualWithdrawRequestDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    const user = req['user'] as any;
    const id = user?.sub;
    return toMemberWithdrawCommand(
      await this.withdrawService.createManualWithdrawRequest(
        body,
        id,
        idempotencyKey,
      ),
    );
  }

  /**
   * Admin action: mark a manual withdraw request as paid. Takes the on-chain
   * tx hash of the admin-side payout and stamps `paid_by` + `paid_at`.
   */
  @UseGuards(AuthAdminGuard, RolesGuard)
  @Roles('approver')
  @RequirePermission('withdraw:approve')
  @MoneyApproval()
  @ApiBody({ type: MarkWithdrawPaidDto })
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Patch(':id/mark-paid')
  async markPaid(
    @Req() req: Request,
    @Param('id') id: string,
    @Body() body: MarkWithdrawPaidDto,
  ) {
    return this.withdrawService.markWithdrawPaid(
      id,
      body,
      // Carries the admin's email for the two-person rule (#3113).
      requireMoneyApprovalActor(req),
      await this.resolveAccess(req),
    );
  }

  /**
   * Admin action (V-2b): approve a pending withdrawal (confirm on-chain
   * settlement). Replaces the removed client-tx_hash -> 'approved' self-promotion
   * in POST /withdraw.
   */
  @UseGuards(AuthAdminGuard, RolesGuard)
  @Roles('approver')
  @RequirePermission('withdraw:approve')
  @MoneyApproval()
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Patch(':id/approve')
  async approveWithdraw(@Req() req: Request, @Param('id') id: string) {
    return this.withdrawService.approveWithdrawRequest(
      id,
      // Carries the admin's email for the two-person rule (#3113).
      requireMoneyApprovalActor(req),
      await this.resolveAccess(req),
    );
  }

  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 20 })
  @ApiBody({ type: LookupWithdrawFeeCouponDto })
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Post('coupons/lookup')
  lookupWithdrawFeeCoupon(
    @Req() req: Request,
    @Body() body: LookupWithdrawFeeCouponDto,
  ) {
    const user = req['user'] as { sub?: string };
    return this.withdrawService.lookupWithdrawFeeCoupon(
      body.code,
      user?.sub as string,
    );
  }

  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard)
  @ApiBody({ type: PreviewWithdrawFeeDto })
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Post('preview-fee')
  previewWithdrawFee(@Req() req: Request, @Body() body: PreviewWithdrawFeeDto) {
    const user = req['user'] as { sub?: string };
    const id = user?.sub;
    return this.withdrawService.previewWithdrawFee(body, id as string);
  }

  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, PlayIntegrityGuard)
  @PlayIntegrityAction('withdraw.bank_transfer')
  @ApiBody({ type: CreateWithdrawDto })
  @ApiSecurity('access-token') // Apply the security scheme defined globally
  @ApiBearerAuth() // This directly applies Bearer authentication
  @Post('bank-transfer')
  async createBankTransfer(
    @Req() req: Request,
    @Body() createWithdrawDto: CreateWithdrawDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
  ) {
    const user = req['user'] as any;
    const id = user?.sub;
    return toMemberWithdrawCommand(
      await this.withdrawService.createBankTransfer(
        createWithdrawDto,
        id,
        idempotencyKey,
      ),
    );
  }

  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard)
  // @ApiBody({ type: GetWithdrawTransactionsDTO })
  @ApiQuery({ type: GetWithdrawTransactionsDTO })
  @ApiQuery({
    name: 'page',
    required: false,
    type: Number,
    description: 'Page number',
  })
  @ApiQuery({
    name: 'limit',
    required: false,
    type: Number,
    description: 'Items per page',
  })
  @ApiQuery({
    name: 'search',
    required: false,
    type: String,
    description: 'Transaction status',
  })
  @ApiSecurity('access-token') // Apply the security scheme defined globally
  @ApiBearerAuth()
  @Get()
  // @Query, not @Param: the route has no path params, so validating the empty
  // params object against a DTO with required page/limit rejected every call
  // (the support chat's withdrawal picker always failed).
  async findAll(
    @Query() params: GetWithdrawTransactionsDTO,
    @Req() req: Request,
  ) {
    const user = req['user'] as any;
    const id = user?.sub;
    return toMemberWithdrawPage(await this.withdrawService.findAll(params, id));
  }

  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard)
  @ApiSecurity('access-token') // Apply the security scheme defined globally
  @ApiBearerAuth()
  @Get('detail/:id')
  async withdrawDetail(@Req() req: Request, @Param('id') id: string) {
    // IDOR fix: scope the lookup to the authenticated requester so a user can
    // only read their own withdrawal (was readable for ANY ObjectId, leaking
    // email/mobile/amount/tx_hash).
    const requesterId = (req.user as { sub?: string } | undefined)?.sub;
    return toMemberWithdrawDetail(
      await this.withdrawService.detailWithdraw(id, requesterId),
    );
  }

  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, PlayIntegrityGuard)
  @PlayIntegrityAction('withdraw.method_create')
  @ApiBody({ type: CreateWithdrawMethod })
  @ApiSecurity('access-token') // Apply the security scheme defined globally
  @ApiBearerAuth()
  @Post('methods')
  createWithdrawMethod(
    @Body() createWithdrawMethod: CreateWithdrawMethod,
    @Req() req: Request,
  ) {
    const user = req['user'] as any;
    const id = user?.sub;
    // const analyticsContext = extractAnalyticsContext(req, {
    //   userId: id,
    // });
    return this.withdrawService.createWithdrawMethod(createWithdrawMethod, id);
  }

  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard)
  @ApiSecurity('access-token') // Apply the security scheme defined globally
  @ApiBearerAuth()
  @Get('banks')
  getBankList() {
    return this.withdrawService.getBankList();
  }

  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard)
  @ApiSecurity('access-token') // Apply the security scheme defined globally
  @ApiBearerAuth()
  @Get('methods/:id')
  getMethodId(@Param('id') id: string, @Req() req: Request) {
    // V-3 IDOR: scope to the authenticated caller so a member can only read
    // their own saved payout method (was readable for ANY method ObjectId).
    const userId = (req.user as { sub?: string } | undefined)?.sub;
    return this.withdrawService.getMethodId(id, userId);
  }

  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard)
  @ApiSecurity('access-token') // Apply the security scheme defined globally
  @ApiBearerAuth()
  @Get('methods-list')
  getMethodList(@Req() req: Request) {
    const user = req['user'] as any;
    const id = user?.sub;
    return this.withdrawService.getMethodList(id);
  }

  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard)
  @ApiBody({ type: CreateWithdrawMethod })
  @ApiSecurity('access-token') // Apply the security scheme defined globally
  @ApiBearerAuth()
  @Delete('methods/:id')
  deleteMethodData(@Param('id') id: string, @Req() req: Request) {
    // V-3 IDOR: scope to the authenticated caller so a member cannot delete
    // another user's saved payout method by guessing its _id.
    const userId = (req.user as { sub?: string } | undefined)?.sub;
    return this.withdrawService.deleteMethodData(id, userId);
  }

  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, PlayIntegrityGuard)
  @PlayIntegrityAction('withdraw.method_update')
  @ApiBody({ type: CreateWithdrawMethod })
  @ApiSecurity('access-token') // Apply the security scheme defined globally
  @ApiBearerAuth()
  @Patch('methods/:id')
  updateMethodData(
    @Param('id') id: string,
    @Body() body: CreateWithdrawMethod,
    @Req() req: Request,
  ) {
    // V-3 IDOR: scope to the authenticated caller so a member cannot overwrite
    // another user's bank details (payout redirect) by guessing its _id.
    const userId = (req.user as { sub?: string } | undefined)?.sub;
    return this.withdrawService.updateMethodData(id, userId, body);
  }

  @UseGuards(
    FirebaseAuthGuard,
    TermsAcceptanceGuard,
    RateLimitGuard,
    PlayIntegrityGuard,
  )
  @RateLimit({ windowMs: 60_000, max: 5 })
  @PlayIntegrityAction('withdraw.payout_details')
  @ApiBody({ type: CorrectWithdrawPayoutDetailsDto })
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Patch('payout-details')
  correctPayoutDetails(
    @Body() body: CorrectWithdrawPayoutDetailsDto,
    @Req() req: Request,
  ) {
    const userId = (req.user as { sub?: string } | undefined)?.sub;
    return this.withdrawService.correctPayoutDetails(userId, body);
  }

  // Reward minting is superadmin-only. `AuthAdminGuard` alone authenticates but
  // never authorizes, and `RolesGuard` fails open without `@Roles`, so omitting
  // either line here reopens all three routes to every admin down to `viewer`.
  //
  // #3113: the grants (not create-reward-list, which edits the reward table
  // and grants nothing) are money approvals. `@MoneyApproval()` makes them
  // Accountant-only once WITHDRAW_APPROVAL_ACCOUNTANT_ONLY=1.
  @UseGuards(AuthAdminGuard, RolesGuard)
  @Roles('superadmin')
  @MoneyApproval()
  @Patch('admin/add-reward-conversion')
  async adminAddRewardConversion(@Req() req: Request) {
    return this.withdrawService.adminAddRewardConversionForQuest(
      await this.resolveAccess(req),
    );
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @Roles('superadmin')
  @ApiBody({ type: RequestCreateRewardList })
  @Post('create-reward-list')
  async createRewardList(
    @Body() body: RequestCreateRewardList,
    @Req() req: Request,
  ) {
    return this.withdrawService.createRewardList(
      body,
      await this.resolveAccess(req),
    );
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @Roles('superadmin')
  @MoneyApproval()
  @Post('create-conversion-reward')
  @ApiBody({ type: RequestCreateConversionReward })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description:
      'Stable command key; an identical retry returns the first reward conversion',
  })
  @ApiHeader({
    name: 'X-Expected-Admin-Id',
    required: true,
    description:
      'Admin identity bound to the reviewed command; must match the authenticated actor',
  })
  async createConversionReward(
    @Req() req: Request,
    @Body() body: RequestCreateConversionReward,
    @Headers('idempotency-key') idempotencyKey?: string,
    @Headers('x-expected-admin-id') expectedAdminId?: string,
  ) {
    const actor = requireAdminActor(req);
    assertExpectedAdminActor(expectedAdminId, actor.id);
    return this.withdrawService.createConversionReward(
      body,
      idempotencyKey,
      actor,
      await this.resolveAccess(req),
    );
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @Roles('superadmin')
  @MoneyApproval()
  @Post('distribute-quest-rank')
  @ApiBody({ type: RequestDistributeQuestRank })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description:
      'Stable command key; an identical retry returns the first reward conversion',
  })
  @ApiHeader({
    name: 'X-Expected-Admin-Id',
    required: true,
    description:
      'Admin identity bound to the reviewed command; must match the authenticated actor',
  })
  async distributeQuestRank(
    @Req() req: Request,
    @Body() body: RequestDistributeQuestRank,
    @Headers('idempotency-key') idempotencyKey?: string,
    @Headers('x-expected-admin-id') expectedAdminId?: string,
  ) {
    const actor = requireAdminActor(req);
    assertExpectedAdminActor(expectedAdminId, actor.id);
    return this.withdrawService.distributeQuestRank(
      body,
      idempotencyKey,
      actor,
      await this.resolveAccess(req),
    );
  }
}
