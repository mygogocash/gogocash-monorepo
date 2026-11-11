import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Query,
  UseGuards,
  Req,
  UseInterceptors,
  UploadedFiles,
  Header,
  Headers,
  Optional,
} from '@nestjs/common';
import { PointService } from './point.service';
import { ReferralProgrammeService } from './referral-programme.service';
import { SaveReferralProgrammeDto } from './dto/save-referral-programme.dto';
import { AdminCreatePointDto, CreatePointDto } from './dto/create-point.dto';
import { ApiBearerAuth, ApiBody, ApiSecurity } from '@nestjs/swagger';
import { Request } from 'express';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { TermsAccess } from 'src/legal-documents/terms-access.decorator';
import { TasksService } from './tasksService';
import { AdminMcpRead } from 'src/admin/admin-mcp-write';
import {
  AdminWriteOperation,
  AuthAdminGuard,
} from 'src/admin/jwt-auth-admin.guard';
import {
  CloseQuestDto,
  CreateQuestRevisionDto,
  CreateQuestDto,
  PublishQuestRevisionDto,
  QuestMediaQaCleanupDto,
  UpdateQuestCampaignDto,
  UpdateQuestRewardsDto,
  UpdateQuestTasksDto,
} from './dto/create-quest.dto';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import { multerLimits } from 'src/common/multer-limits';
import { resolveMaxUploadBytes } from 'src/media/media-folders.config';
import { RolesGuard } from 'src/admin/roles.guard';
import { Roles } from 'src/admin/roles.decorator';
import { MoneyApproval } from 'src/admin/money-approval';
import { QuestMediaQaService } from './quest-media-qa.service';
import { QuestTaskCatalogService } from './quest-task-catalog.service';
import { QuestRevisionService } from './quest-revision.service';
import { RateLimit } from 'src/auth/rate-limit.decorator';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { WebMcpBudgetGuard } from 'src/auth/webmcp-budget.guard';
import {
  QUEST_BANNER_UPLOAD_FIELDS,
  QuestBannerFiles,
} from './quest-media.validation';
import {
  optionalAdminActor,
  requireAdminActor,
  requireMoneyApprovalActor,
} from '../admin/activity/admin-activity.actor';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';
import { requireAdminAccess } from 'src/admin/scope/require-admin-access';
import { requireGlobalSettingWrite } from 'src/admin/scope/global-setting-write';

interface AuthenticatedCustomerRequest extends Request {
  user: { sub: string };
}

@Controller('point')
@TermsAccess('current_required')
export class PointController {
  constructor(
    private readonly pointService: PointService,
    private readonly tasksService: TasksService,
    private readonly questMediaQa: QuestMediaQaService,
    private readonly questTaskCatalog: QuestTaskCatalogService,
    private readonly questRevision: QuestRevisionService,
    private readonly referralProgramme: ReferralProgrammeService,
    @Optional() private readonly adminScope?: AdminScopeService,
  ) {}

  // #5862 R-L7: no scope service is a 403, never head office.
  private resolveAccess(req?: Request) {
    return requireAdminAccess(this.adminScope, req ?? {});
  }

  @Post()
  create(@Body() createPointDto: CreatePointDto) {
    return this.pointService.create(createPointDto);
  }
  findAll() {
    return this.pointService.findAll();
  }

  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard)
  @TermsAccess('essential')
  @ApiSecurity('access-token') // Apply the security scheme defined globally
  @ApiBearerAuth() // This directly applies Bearer authentication
  @Get()
  findOne(@Req() req: Request) {
    const user = req['user'] as any;
    const id = user?.sub;
    return this.pointService.getPoint(id);
  }

  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard)
  @TermsAccess('essential')
  @ApiSecurity('access-token') // Apply the security scheme defined globally
  @ApiBearerAuth() // This directly applies Bearer authentication
  @Get('referral-list')
  getListReferral(@Req() req: Request) {
    const user = req['user'] as any;
    const id = user?.sub;
    return this.pointService.getListReferral(id);
  }

  // @Patch(':id')
  // update(@Param('id') id: string, @Body() updatePointDto: UpdatePointDto) {
  //   return this.pointService.update(+id, updatePointDto);
  // }

  // @Delete(':id')
  // remove(@Param('id') id: string) {
  //   return this.pointService.remove(+id);
  // }

  // SECURITY (prod-readiness F2): this endpoint returns every user's email and
  // per-conversion sale amounts. It has no first-party customer consumer (the
  // public leaderboard uses `check-points`), so it is admin-only like the other
  // cross-user analytics routes (get-quest-all, get-spacial-point-next-round).
  @UseGuards(AuthAdminGuard, RolesGuard)
  @Roles('viewer')
  @Get('quest-list/:startDate/:endDate')
  async getQuestRankList(
    @Param('startDate') startDate: string,
    @Param('endDate') endDate: string,
    @Req() req?: Request,
  ) {
    return this.pointService.getQuestRankList(
      startDate,
      endDate,
      undefined,
      await this.resolveAccess(req),
    );
    // return this.pointService.getQuestRankListOfPoint(startDate, endDate);
  }

  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard)
  @TermsAccess('essential')
  @ApiSecurity('access-token') // Apply the security scheme defined globally
  @ApiBearerAuth() // This directly applies Bearer authentication
  @Get('my-quest-list/:startDate/:endDate')
  getMyQuestRank(
    @Req() req: Request,
    @Param('startDate') startDate: string,
    @Param('endDate') endDate: string,
  ) {
    const user = req['user'] as any;
    const id = user?.sub;
    // return this.pointService.getMyQuestRankList(id);
    return this.pointService.getMyQuestRankListOfPoint(id, startDate, endDate);
  }

  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @TermsAccess('essential')
  @RateLimit({
    windowMs: 60_000,
    max: 30,
    key: 'quest-live-rank-authenticated',
    authenticatedPrincipal: { maxPerClient: 600 },
  })
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Header('Cache-Control', 'private, no-store')
  @Get('quest-live-rank/:startDate/:endDate')
  getQuestLiveRank(
    @Req() req: AuthenticatedCustomerRequest,
    @Param('startDate') startDate: string,
    @Param('endDate') endDate: string,
  ) {
    return this.pointService.getQuestLiveRankBundle(
      req.user.sub,
      startDate,
      endDate,
    );
  }

  /**
   * The signed-in customer's board and place for ONE named quest.
   *
   * The dated sibling above answers "the quest covering these dates", pinned to
   * GGQ. That question stopped having one answer when a sponsor quest could run
   * alongside the monthly campaign, so the quest chooser names the quest it
   * wants instead.
   */
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @TermsAccess('essential')
  @RateLimit({
    windowMs: 60_000,
    max: 30,
    key: 'quest-live-rank-authenticated',
    authenticatedPrincipal: { maxPerClient: 600 },
  })
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Header('Cache-Control', 'private, no-store')
  @Get('quest-rank/:questId')
  getQuestRankForQuest(
    @Req() req: AuthenticatedCustomerRequest,
    @Param('questId') questId: string,
  ) {
    return this.pointService.getQuestLiveRankBundleForQuest(
      req.user.sub,
      questId,
    );
  }

  /**
   * Public leaderboard for ONE named quest. Same PII-stripped projection and
   * the same conservative rate budget as the dated public route below.
   */
  @UseGuards(RateLimitGuard)
  @RateLimit({
    windowMs: 60_000,
    max: 120,
    key: 'quest-leaderboard-public',
  })
  @Get('quest-leaderboard/:questId')
  getQuestLeaderboardForQuest(@Param('questId') questId: string) {
    return this.pointService.getQuestLeaderboardForQuest(questId);
  }

  // Public quest leaderboard. SECURITY (prod-readiness F1): served via the
  // PII-stripped projection so this unauthenticated route cannot leak user
  // email or per-user merchant purchase history.
  // Rate budget is conservative (120/min) because when CF_EDGE_SECRET is unset
  // the guard keys on client IP / unknown (spoofable).
  @UseGuards(RateLimitGuard)
  @RateLimit({
    windowMs: 60_000,
    max: 120,
    key: 'quest-leaderboard-public',
  })
  @Get('check-points/:startDate/:endDate')
  addPoint(
    @Param('startDate') startDate: string,
    @Param('endDate') endDate: string,
  ) {
    // return this.tasksService.handleCron();
    return this.pointService.getPublicQuestLeaderboard(startDate, endDate);
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Roles('superadmin')
  @AdminWriteOperation()
  @Get('save-points')
  savePoint() {
    return this.tasksService.handleCron();
  }

  @UseInterceptors(
    // prod-readiness F11: cap multipart body size at the multer layer (Multer
    // buffers each field into memory before validation runs).
    FileFieldsInterceptor(QUEST_BANNER_UPLOAD_FIELDS, {
      limits: multerLimits({ fileSize: resolveMaxUploadBytes() }),
    }),
  )
  /**
   * Grant points to one member.
   *
   * @Roles('superadmin') matches the other value-MINTING routes
   * (POST /withdraw/create-conversion-reward, and POST /admin/add-conversion
   * before it was frozen in #3114)
   * rather than the 'approver' tier used for edits: creating balance from
   * nothing is a strictly larger authority than moving an existing row.
   *
   * The Idempotency-Key header is OPTIONAL because neither existing client
   * sends one. Without it the ledger key is derived from the grant's own effect
   * and a repeat is refused as a duplicate; with it an exact retry replays the
   * first grant. See PointService.adminCreatePoint.
   *
   * Replaces a Next.js mock that reported success and wrote nothing.
   */
  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Roles('superadmin')
  // #3113: a point grant is a money grant — Accountant-only once
  // WITHDRAW_APPROVAL_ACCOUNTANT_ONLY=1.
  @MoneyApproval()
  @Post('admin-create-point')
  @ApiBody({ type: AdminCreatePointDto })
  async adminCreatePoint(
    @Body() body: AdminCreatePointDto,
    @Req() req: Request,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.pointService.adminCreatePoint(
      body,
      // #5862 R-M1: the admin's email, so points never go to the admin's own
      // member account.
      requireMoneyApprovalActor(req),
      idempotencyKey,
      await this.resolveAccess(req),
    );
  }

  @UseInterceptors(
    // The admin campaign form posts every field plus its banner files as one
    // multipart body (`buildQuestCampaignFormData`), and multipart is not
    // touched by the JSON body parser — without Multer here `@Body()` arrives
    // empty and EVERY required field on CreateQuestDto fails at once, so
    // creating a quest was impossible while editing one still worked. The
    // sibling routes (admin-create-point, PATCH admin-quest/:id/campaign)
    // already declare this; `@UploadedFiles()` below is inert without it.
    //
    // prod-readiness F11: cap multipart body size at the multer layer (Multer
    // buffers each field into memory before validation runs).
    FileFieldsInterceptor(QUEST_BANNER_UPLOAD_FIELDS, {
      limits: multerLimits({ fileSize: resolveMaxUploadBytes() }),
    }),
  )
  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiSecurity('access-token') // Apply the security scheme defined globally
  @ApiBearerAuth() // This directly applies Bearer authentication
  @Post('create-quest')
  @Roles('superadmin')
  @ApiBody({ type: CreateQuestDto })
  createQuest(
    @Body() createQuestDto: CreateQuestDto,
    @UploadedFiles()
    files: QuestBannerFiles,
    @Req() req: Request,
  ) {
    return this.pointService.createQuest(
      createQuestDto,
      files,
      optionalAdminActor(req),
    );
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Roles('superadmin')
  @Get('admin-quest-media/readiness')
  getQuestMediaReadiness() {
    return this.questMediaQa.readiness();
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Roles('superadmin')
  @Get('admin-quest-media/qa-status/:requestKey')
  getQuestMediaQaStatus(@Param('requestKey') requestKey: string) {
    return this.questMediaQa.status(requestKey);
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Roles('superadmin')
  @Post('admin-quest-media/qa-cleanup')
  @ApiBody({ type: QuestMediaQaCleanupDto })
  cleanupQuestMediaAcceptance(@Body() input: QuestMediaQaCleanupDto) {
    return this.questMediaQa.cleanupAcceptance(input);
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiSecurity('access-token') // Apply the security scheme defined globally
  @ApiBearerAuth() // This directly applies Bearer authentication
  @Patch('close-quest')
  @Roles('superadmin')
  @ApiBody({ type: CloseQuestDto })
  closeQuest(@Body() closeQuestDto: CloseQuestDto, @Req() req: Request) {
    return this.pointService.closeQuest(closeQuestDto, optionalAdminActor(req));
  }

  @UseGuards(AuthAdminGuard, RolesGuard, WebMcpBudgetGuard)
  @ApiSecurity('access-token') // Apply the security scheme defined globally
  @ApiBearerAuth() // This directly applies Bearer authentication
  @Roles('viewer')
  @AdminMcpRead()
  @Get('admin-get-quest')
  async getAdminQuestOpen(@Req() req?: Request) {
    // #5862 R-L7: no scope service is a 403, never an unscoped list.
    return this.pointService.getQuestAdmin(await this.resolveAccess(req));
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Roles('viewer')
  @Get('admin-quest-capabilities')
  getQuestManagementCapabilities() {
    return this.pointService.getQuestManagementCapabilities();
  }

  @UseInterceptors(
    // prod-readiness F11: cap multipart body size at the multer layer (Multer
    // buffers each field into memory before validation runs).
    FileFieldsInterceptor(QUEST_BANNER_UPLOAD_FIELDS, {
      limits: multerLimits({ fileSize: resolveMaxUploadBytes() }),
    }),
  )
  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Roles('superadmin')
  @Patch('admin-quest/:id/campaign')
  @ApiBody({ type: UpdateQuestCampaignDto })
  updateQuestCampaign(
    @Param('id') id: string,
    @Body() updateQuestCampaignDto: UpdateQuestCampaignDto,
    @UploadedFiles() files: QuestBannerFiles,
    @Req() req: Request,
  ) {
    return this.pointService.updateQuestCampaign(
      id,
      updateQuestCampaignDto,
      files,
      optionalAdminActor(req),
    );
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Roles('superadmin')
  @Patch('admin-quest/:id/tasks')
  @ApiBody({ type: UpdateQuestTasksDto })
  updateQuestTasks(
    @Param('id') id: string,
    @Body() updateQuestTasksDto: UpdateQuestTasksDto,
    @Req() request: Request,
  ) {
    // #1300 — task economics may now move mid-campaign, so who changed them is
    // part of the record. requireAdminActor fails closed on a token with no
    // stable subject rather than writing an anonymous audit row.
    return this.pointService.updateQuestTasks(
      id,
      updateQuestTasksDto,
      requireAdminActor(request),
    );
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Roles('superadmin')
  @Patch('admin-quest/:id/rewards')
  @ApiBody({ type: UpdateQuestRewardsDto })
  updateQuestRewards(
    @Param('id') id: string,
    @Body() updateQuestRewardsDto: UpdateQuestRewardsDto,
    @Req() req: Request,
  ) {
    return this.pointService.updateQuestRewards(
      id,
      updateQuestRewardsDto,
      optionalAdminActor(req),
    );
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Roles('viewer')
  @Get('admin-quest/:id/leaderboard')
  async getQuestAdminLeaderboard(
    @Param('id') id: string,
    @Req() req?: Request,
    @Query('userId') userId?: string,
  ) {
    const access = await this.resolveAccess(req);
    const rawUserId = (req?.query as Record<string, unknown> | undefined)
      ?.userId;
    const effectiveUserId =
      userId ?? (typeof rawUserId === 'string' ? rawUserId : undefined);
    return effectiveUserId !== undefined
      ? this.pointService.getQuestAdminLeaderboard(id, access, effectiveUserId)
      : this.pointService.getQuestAdminLeaderboard(id, access);
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Roles('superadmin')
  @Get('admin-quest/:id/score-status')
  getQuestProvisionalScoreStatus(@Param('id') id: string) {
    return this.pointService.getQuestProvisionalScoreStatus(id);
  }

  /**
   * Viewer-safe live-scoring flag for Quest home (#4246 BE-14). Same 400/404/503
   * words as `score-status`; that Super Admin route keeps job counts and leases.
   */
  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Roles('viewer')
  @Get('admin-quest/:id/live-scoring')
  getQuestLiveScoring(@Param('id') id: string) {
    return this.pointService.getQuestLiveScoring(id);
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Roles('viewer')
  @Get('admin-quest/:id/effective-tasks')
  async getQuestAdminEffectiveTasks(
    @Param('id') id: string,
    @Req() req?: Request,
  ) {
    return this.questTaskCatalog.getAdminCatalog(
      id,
      await this.resolveAccess(req),
    );
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Roles('superadmin')
  @Post('admin-quest/:id/revisions')
  createQuestRevision(
    @Req() req: Request,
    @Param('id') id: string,
    @Body() input: CreateQuestRevisionDto,
  ) {
    return this.questRevision.createRevision(
      id,
      input,
      String((req['user'] as any)?.sub ?? ''),
    );
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Roles('superadmin')
  @Post('admin-quest/:id/publish')
  publishQuestRevision(
    @Req() req: Request,
    @Param('id') id: string,
    @Body() input: PublishQuestRevisionDto,
  ) {
    return this.questRevision.publishRevision(
      id,
      input,
      String((req['user'] as any)?.sub ?? ''),
    );
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Roles('viewer')
  @Get('admin-quest/:id/task-deeplinks')
  async getQuestTaskDeeplinkSummary(
    @Param('id') id: string,
    @Req() req?: Request,
  ) {
    return this.pointService.getQuestTaskDeeplinkSummary(
      id,
      await this.resolveAccess(req),
    );
  }

  @Get('get-quest-open')
  getQuestOpen() {
    return this.pointService.getQuestOpen();
  }

  /**
   * Every quest running right now. `get-quest-open` answers "THE quest", which
   * only had one right answer while a single campaign could be live; this is
   * what the customer's quest list reads.
   */
  @UseGuards(RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 60 })
  @Get('quests-live')
  getLiveQuests() {
    return this.pointService.getLiveQuests();
  }

  @UseGuards(RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 60 })
  @Get('quest-task-catalog')
  getQuestTaskCatalog() {
    return this.questTaskCatalog.getPublicCatalog();
  }

  /**
   * The catalogue for one named quest. Declared AFTER the bare route so
   * `quest-task-catalog` is never captured as a quest id. The service resolves
   * only quests that are live right now — a draft or a closed quest is not the
   * customer's business.
   */
  @UseGuards(RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 60 })
  @Get('quest-task-catalog/:questId')
  getQuestTaskCatalogForQuest(@Param('questId') questId: string) {
    return this.questTaskCatalog.getPublicCatalogForQuest(questId);
  }

  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard)
  @TermsAccess('essential')
  @ApiSecurity('access-token') // Apply the security scheme defined globally
  @ApiBearerAuth() // This directly applies Bearer authentication
  @Get('get-quest-social')
  getQuestSocial(@Req() req: Request) {
    const user = req['user'] as any;
    const id = user?.sub;
    return this.pointService.getQuestSocial(id);
  }

  @Get('get-quest-all')
  getQuestAll() {
    return this.pointService.getQuestAll();
  }

  // Admin/internal round aggregation — returns user PII (email, aff_sub*);
  // must not be reachable unauthenticated.
  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiBearerAuth()
  @Roles('viewer')
  @Get('get-quest-all/:startDate/:endDate')
  async getQuestEndToRound(
    @Param('startDate') startDate: string,
    @Param('endDate') endDate: string,
    @Req() req?: Request,
  ) {
    return this.pointService.getQuestEndTRound(
      startDate,
      endDate,
      await this.resolveAccess(req),
    );
  }

  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 20, key: 'quest-social-claim' })
  @ApiSecurity('access-token') // Apply the security scheme defined globally
  @ApiBearerAuth() // This directly applies Bearer authentication
  @Patch('quest-social/:type/:action')
  questSocial(
    @Req() req: Request,
    @Param('type') type: string,
    @Param('action') action: string,
  ) {
    const user = req['user'] as any;
    const id = user?.sub;
    return this.pointService.questSocial(id, type, action);
  }

  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 20, key: 'quest-social-claim' })
  @ApiSecurity('access-token') // Apply the security scheme defined globally
  @ApiBearerAuth() // This directly applies Bearer authentication
  @Patch('update-quest-social/:id')
  updateQuestSocial(@Req() req: Request, @Param('id') id: string) {
    const user = req['user'] as any;
    const userId = user?.sub;
    return this.pointService.updateQuestSocial(userId, id);
  }

  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard)
  @TermsAccess('essential')
  @ApiSecurity('access-token') // Apply the security scheme defined globally
  @ApiBearerAuth() // This directly applies Bearer authentication
  @Get('get-my-point-sum-all-month')
  getMyPointSumAllMonth(@Req() req: Request) {
    const user = req['user'] as any;
    const id = user?.sub;
    return this.pointService.getMyPointSumEveryMonth(id);
  }

  // Admin/internal special-point round calculation — returns user PII
  // (email); must not be reachable unauthenticated.
  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiBearerAuth()
  @Roles('viewer')
  @Get('get-spacial-point-next-round/:startDate/:endDate')
  async getSpacialPointNextRound(
    @Param('startDate') startDate: string,
    @Param('endDate') endDate: string,
    @Req() req?: Request,
  ) {
    return this.pointService.getSpacialPointNextRound(
      startDate,
      endDate,
      await this.resolveAccess(req),
    );
  }

  /*
   * The referral offer, read as one thing.
   *
   * Open, like the percentage endpoint it replaces the need for: the card is
   * drawn before anyone signs in, and this returns only the offer a member is
   * about to be shown. It carries the percentage AND the words together, so the
   * card can never render a rate from one moment beside copy from another.
   */
  @Get('referral-programme')
  async getReferralProgramme() {
    return this.referralProgramme.getForApp();
  }

  /*
   * What the admin page edits: the raw stored text plus whatever is currently
   * wrong with it — including a sentence the app is refusing to serve, which is
   * the only way an operator can see it to fix it.
   */
  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiBearerAuth()
  @Roles('superadmin')
  @Get('admin-referral-programme')
  async getReferralProgrammeForAdmin() {
    return this.referralProgramme.getForAdmin();
  }

  /*
   * Superadmin, matching the percentage these sentences describe. The actor is
   * resolved from the session rather than taken from the body: this text is
   * quoted to members as the terms of a payout, so the one thing that must not
   * be forgeable is who changed it.
   *
   * #5301 and #5326: the card and its rules are one offer for every country,
   * so they are head office's: a region lead or a country-scoped Super Admin
   * is refused (403, nothing stored). Both reads are unchanged.
   *
   * #3960 (round 2 delta N2): rate limited, after the admin guards. A Pause or
   * Resume with a reason writes a Platform activity row even when the hold
   * does not move, so a loop could otherwise bury the real flips. No other
   * admin write in this controller has a limit; this takes the admin endpoint
   * skill's standard one, 10 a minute per client.
   */
  @UseGuards(AuthAdminGuard, RolesGuard, RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 10 })
  @ApiBearerAuth()
  @ApiBody({ type: SaveReferralProgrammeDto })
  @Roles('superadmin')
  @Patch('admin-referral-programme')
  async saveReferralProgramme(
    @Body() dto: SaveReferralProgrammeDto,
    @Req() req?: Request,
  ) {
    const actor = requireAdminActor(req ?? {});
    await requireGlobalSettingWrite(this.adminScope, req ?? {});
    return this.referralProgramme.save(dto, actor);
  }
}
