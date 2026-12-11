import {
  Controller,
  Delete,
  Get,
  Body,
  Patch,
  Param,
  UseGuards,
  Query,
  Put,
  Req,
  Post,
  UploadedFile,
  UseInterceptors,
  Res,
  BadRequestException,
  HttpCode,
  Optional,
} from '@nestjs/common';
import { UserService } from './user.service';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { WebMcpBudgetGuard } from 'src/auth/webmcp-budget.guard';
import { RateLimit } from 'src/auth/rate-limit.decorator';
import { MyCashbackClaimService } from './mycashback-claim.service';
import { isReferralLinkShape } from './referral-link-open';
import { resolveReferralViewId } from './referral-view-id';
import { ReportReferralLinkOpenDto } from './dto/referral-link-open.dto';
import { ReportReferralStepDto } from './dto/referral-step.dto';
import { FileReferralClaimDto } from './dto/referral-claim.dto';
import { NameMyInviterDto } from './dto/referral-name-inviter.dto';
import { ReportReferralShareDto } from './dto/referral-share.dto';
import { isReferralShareChannel } from './referral-share';
import {
  ClaimMyCashbackByPhoneDto,
  RequestMyCashbackEmailClaimDto,
  VerifyMyCashbackEmailClaimDto,
} from './dto/mycashback-claim.dto';
import { UpdateCountryDto } from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { UpdateUserLocaleDto } from './dto/update-user-locale.dto';
import { Types } from 'mongoose';
import { AdminMcpRead } from 'src/admin/admin-mcp-write';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';
import { requireAdminAccess } from 'src/admin/scope/require-admin-access';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { recordAdminRead } from 'src/admin/activity/admin-activity-read';
import { RolesGuard } from 'src/admin/roles.guard';
import { Roles } from 'src/admin/roles.decorator';
import { ApiBearerAuth, ApiResponse, ApiSecurity } from '@nestjs/swagger';
import { Request, Response } from 'express';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { FileInterceptor } from '@nestjs/platform-express';
import sharp from 'sharp';
import { multerLimits } from 'src/common/multer-limits';
import { resolveMaxUploadBytes } from 'src/media/media-folders.config';
import { MyCashbackLinkingClosedGuard } from './mycashback-linking-closed.guard';
import { WelcomeEmailService } from 'src/notification/welcome-email.service';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { TermsAccess } from 'src/legal-documents/terms-access.decorator';
/** Pixel cap applied before an avatar is decoded. */
const AVATAR_MAX_INPUT_PIXELS = 40_000_000;
const PNG_SIGNATURE = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);

/** JPEG, PNG or WebP, identified from the bytes; anything else is `null`. */
function sniffAvatarFormat(buffer: Buffer): 'jpeg' | 'png' | 'webp' | null {
  if (
    buffer.length >= 3 &&
    buffer[0] === 0xff &&
    buffer[1] === 0xd8 &&
    buffer[2] === 0xff
  ) {
    return 'jpeg';
  }
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return 'png';
  }
  if (
    buffer.length >= 12 &&
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'webp';
  }
  return null;
}

/**
 * Accept an avatar only when its bytes are JPEG, PNG or WebP (the client's
 * declared mimetype is not trusted), then re-encode it through sharp so only
 * freshly encoded pixels are stored. The stored mimetype and file extension
 * come from that re-encoded output, and the re-encode drops all metadata,
 * including any GPS position the camera embedded. Resizing is left to the
 * media optimizer downstream, so stored avatar dimensions are unchanged.
 */
async function reencodeAvatarUpload(
  file: Express.Multer.File | undefined,
): Promise<Express.Multer.File> {
  const buffer = file?.buffer;
  if (!buffer?.length) {
    throw new BadRequestException('Avatar must be an image file');
  }
  if (!sniffAvatarFormat(buffer)) {
    throw new BadRequestException('Avatar must be a JPEG, PNG, or WebP image.');
  }
  let encoded: Buffer;
  try {
    encoded = await sharp(buffer, { limitInputPixels: AVATAR_MAX_INPUT_PIXELS })
      .rotate() // bake EXIF orientation in before the re-encode strips it
      .webp({ quality: 100, alphaQuality: 100 })
      .toBuffer();
  } catch {
    throw new BadRequestException(
      'We could not read that image. Choose a different photo.',
    );
  }
  const name = file.originalname?.trim() || 'avatar';
  const dotIndex = name.lastIndexOf('.');
  const base = dotIndex > 0 ? name.slice(0, dotIndex) : name;
  return {
    ...file,
    buffer: encoded,
    mimetype: 'image/webp',
    originalname: `${base}.webp`,
    size: encoded.length,
  };
}

@Controller('user')
export class UserController {
  constructor(
    private readonly userService: UserService,
    private readonly myCashbackClaimService: MyCashbackClaimService,
    private readonly adminActivity: AdminActivityService,
    @Optional() private readonly adminScope?: AdminScopeService,
    /**
     * #5726 slice 5.6: the welcome email, started by a language sync. Optional
     * like `adminScope`; NotificationModule always supplies it. A missing
     * service sends no welcome, never fails a language sync.
     */
    @Optional() private readonly welcomeEmail?: WelcomeEmailService,
  ) {}

  /**
   * Public by design: the friend reading it has no account yet — that is the
   * whole point of an invite. Returns the inviter's picture and username and
   * nothing else (founder decision 2026-08-31).
   *
   * Rate-limited hard because a six-character code is short enough to try at
   * random, and this is the one pre-auth route that reads another member's row.
   * A miss and a hit are the same shape, so the limiter is the real defence.
   */
  @UseGuards(RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 20 })
  @Get('referrer/:code')
  @ApiResponse({
    status: 200,
    description: "The inviter's public card, or null",
  })
  async getReferrerCard(@Param('code') code: string) {
    return { referrer: await this.userService.getReferrerCard(code) };
  }

  /**
   * Write down that an invite link was opened (#2608, corrected by #2739).
   *
   * A beacon, not a query. The client reports this because the server cannot
   * see it: the card read beside this one re-fires from persisted state on
   * every auth-screen mount, and never receives the link shape at all, so
   * LINE arrivals were invisible.
   *
   * Unauthenticated by necessity — the friend has no account yet — so the
   * limiter is the only thing in front of it, matching the card route. The
   * reply is a constant: a caller must not be able to learn whether a code
   * exists, and a funnel write must never surface an error to someone who is
   * mid-signup.
   */
  @UseGuards(RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 20 })
  @Post('referral-link-open')
  @HttpCode(202)
  @ApiResponse({ status: 202, description: 'Accepted; always the same body' })
  async recordReferralLinkOpen(
    @Body() body: ReportReferralLinkOpenDto,
    @Req() req: Request,
  ) {
    try {
      // Only two facts are taken from the caller, and neither is trusted: the
      // value is re-validated downstream, and the shape is checked against the
      // contract. Whether the code resolves to a member is decided by the
      // server — see the service — because it is the server's own fact and
      // the most load-bearing column in the funnel.
      //
      // The rest comes off the request rather than the body, and deliberately:
      // consent is a claim a client on an open endpoint must not be able to
      // make about itself, and the view id is derived here so the raw install
      // id never travels further into the service than the consent lookup.
      const headers = req?.headers as Record<string, unknown> | undefined;
      const consentId = headers?.['x-pdpa-consent-id'];
      await this.userService.recordReferralLinkOpen({
        consentId: typeof consentId === 'string' ? consentId : null,
        value: body?.value,
        linkShape: isReferralLinkShape(body?.link_shape)
          ? body.link_shape
          : null,
        userAgent:
          typeof headers?.['user-agent'] === 'string'
            ? (headers['user-agent'] as string)
            : null,
        viewId: resolveReferralViewId({ headers }),
      });
    } catch {
      // The service already swallows write failures; this covers the rest
      // (a missing model, a DI surprise) so a landing page never sees a 500.
    }
    return { recorded: true };
  }

  /**
   * A friend got one step further through an invitation.
   *
   * Unauthenticated by necessity, exactly like the landing beacon: the friend
   * has no account yet, and the steps worth measuring are the ones they take
   * BEFORE getting one. The rate limiter is the only thing in front of it.
   *
   * What keeps that safe is the allow-list on `step`, not the guard: a caller
   * can say a banner was shown or a button was tapped, and cannot say anybody
   * became a member. That claim is written server-side at the real moment.
   *
   * Identity comes off the headers, never the body — same reasoning as the
   * landing beacon, where consent is the one claim an open endpoint must not
   * let a caller make about itself.
   */
  @UseGuards(RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 40 })
  @Post('referral-step')
  @HttpCode(202)
  @ApiResponse({ status: 202, description: 'Accepted; always the same body' })
  async recordReferralStep(
    @Body() body: ReportReferralStepDto,
    @Req() req: Request,
  ) {
    try {
      const headers = req?.headers as Record<string, unknown> | undefined;
      const consentId = headers?.['x-pdpa-consent-id'];
      await this.userService.recordReferralStep({
        consentId: typeof consentId === 'string' ? consentId : null,
        step: body?.step,
        userAgent:
          typeof headers?.['user-agent'] === 'string'
            ? (headers['user-agent'] as string)
            : null,
        value: body?.value,
        viewId: resolveReferralViewId({ headers }),
      });
    } catch {
      // The service already swallows write failures; this covers the rest so a
      // landing page never sees a 500 from a funnel row.
    }
    return { recorded: true };
  }

  /**
   * The member sent their invite link.
   *
   * Authenticated, unlike the landing beacon beside it, and that changes what
   * the body is allowed to say: who is sharing comes from the bearer and the
   * code from their own account, so the only field left is the channel. A body
   * that could name a referrer or a code would let any signed-in member write
   * sends into somebody else's funnel.
   *
   * `essential` terms access on purpose. A funnel row is not worth blocking
   * behind a terms re-acceptance the member has not been shown yet.
   *
   * Answers a constant, like the landing beacon: nothing a member sees depends
   * on this, and a failed write must never interrupt a share.
   */
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard)
  @TermsAccess('essential')
  @UseGuards(RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 30 })
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Post('referral-share')
  @HttpCode(202)
  @ApiResponse({ status: 202, description: 'Accepted; always the same body' })
  async recordReferralShare(
    @Body() body: ReportReferralShareDto,
    @Req() req: Request,
  ) {
    try {
      const user = req['user'] as { sub?: string } | undefined;
      if (isReferralShareChannel(body?.channel)) {
        await this.userService.recordReferralShare({
          channel: body.channel,
          userId: typeof user?.sub === 'string' ? user.sub : '',
        });
      }
    } catch {
      // The service already swallows write failures; this covers the rest so a
      // member tapping Share never sees an error from a funnel row.
    }
    return { recorded: true };
  }

  /*
   * "Somebody invited me, and it was not counted" (C3).
   *
   * Authenticated, unlike the landing beacons: a claim is made BY a member
   * ABOUT their own account, and the claimant is read from the bearer so a body
   * can never file a claim for somebody else.
   *
   * `essential` terms access, like the share beacon: a member trying to fix a
   * lost invitation must not be stopped by a terms re-acceptance they have not
   * been shown.
   *
   * Nothing here pays anybody or changes who earns from whom. It files a
   * request that a person settles in the admin queue, and the refusal reason is
   * returned so the screen can say WHY rather than "something went wrong".
   */
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard)
  @TermsAccess('essential')
  /*
   * A DAILY per-account ceiling, not just a per-minute one (owner call
   * 2026-09-17). The inviter route answers whether a typed email or phone
   * belongs to a member, which is the answer somebody enumerating wants. A real
   * inviter files one report, occasionally three; thirty a day is far past any
   * honest use and far short of useful probing. The per-client ceiling sits
   * above it so members behind one NAT do not share the small budget.
   */
  @UseGuards(RateLimitGuard)
  @RateLimit({
    windowMs: 86_400_000,
    max: 30,
    authenticatedPrincipal: { maxPerClient: 200 },
  })
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Post('referral-claim')
  @ApiResponse({ status: 201, description: 'Whether the claim was filed' })
  async fileReferralClaim(
    @Body() body: FileReferralClaimDto,
    @Req() req: Request,
  ) {
    const user = req['user'] as { sub?: string } | undefined;
    const result = await this.userService.fileReferralClaim({
      method: body?.method,
      userId: typeof user?.sub === 'string' ? user.sub : '',
      value: body?.value,
    });
    return { filed: result.filed, reason: result.reason ?? null };
  }

  /**
   * "Who invited you?" — answered by the friend themselves.
   *
   * The counterpart to `POST referral-claim` and the stronger half of it. That
   * one has the inviter name a friend who is never asked; this has the one
   * person with nothing to gain say who invited them. Both credit, and the two
   * are told apart afterwards by the evidence recorded on the row.
   *
   * Identity comes from the bearer. A body carrying the friend would let
   * anybody name an inviter onto somebody else's account.
   */
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard)
  @TermsAccess('essential')
  /*
   * A code is six characters of Crockford Base32, so the space is small enough
   * to walk if nothing stops it — and a hit would credit a stranger's account
   * to whoever was guessing. Ten a day is far past a friend reading one code
   * off a chat message and mistyping it twice.
   */
  @UseGuards(RateLimitGuard)
  @RateLimit({
    windowMs: 86_400_000,
    max: 10,
    authenticatedPrincipal: { maxPerClient: 100 },
  })
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Post('referral-inviter')
  @ApiResponse({ status: 201, description: 'Whether the inviter was recorded' })
  async nameMyInviter(@Body() body: NameMyInviterDto, @Req() req: Request) {
    const user = req['user'] as { sub?: string } | undefined;
    const userId = typeof user?.sub === 'string' ? user.sub : '';
    const result = await this.userService.nameMyInviter({
      code: body?.code,
      source: body?.source,
      userId,
    });
    if (result.named !== true) {
      return { named: result.named, reason: result.reason ?? null };
    }
    /*
     * #3101 — the named answer tells the app whether to say "{name} will get
     * a bonus when you shop.": the caller's OWN sign-up stamp while payouts
     * are not on hold, never the live switch. Additive; refusals keep the
     * reply they had, since they promise nothing.
     */
    return {
      named: true,
      reason: null,
      bonus_eligible: await this.userService.ownReferralBonusEligible(userId),
    };
  }

  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard)
  @TermsAccess('essential')
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Get('referral-claim')
  @ApiResponse({ status: 200, description: 'Reports this member filed' })
  async getReferralClaim(@Req() req: Request) {
    const user = req['user'] as { sub?: string } | undefined;
    return this.userService.listReferralReports({
      userId: typeof user?.sub === 'string' ? user.sub : '',
    });
  }

  /*
   * What we still hold about this visitor's invite landings, and a way to be
   * rid of it early (C2).
   *
   * Unauthenticated for the same reason the beacons beside it are: the person
   * asking has no account, and the record exists precisely because they never
   * made one. Identity comes off the consent header, so a caller can only ever
   * ask about — and delete — rows their own device wrote. A view id in the body
   * would make this an endpoint for erasing other people's records.
   *
   * Both answer a constant shape rather than an error, because a privacy screen
   * that fails reads as a refusal to the person standing in front of it.
   *
   * Recording has had no switch since #3101, and neither of these depends on
   * one: both answer from the rows actually held, so the screen can never
   * claim we hold nothing while we do.
   */
  @UseGuards(RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 20 })
  @Get('referral-view')
  @ApiResponse({ status: 200, description: 'What is held for this device' })
  async getReferralView(@Req() req: Request) {
    const consentId = (req?.headers as Record<string, unknown> | undefined)?.[
      'x-pdpa-consent-id'
    ];
    const summary = await this.userService.summariseReferralView({
      consentId: typeof consentId === 'string' ? consentId : null,
    });
    return {
      deletes_on: summary.deletesOn ? summary.deletesOn.toISOString() : null,
      held: summary.held,
    };
  }

  @UseGuards(RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 10 })
  @Delete('referral-view')
  @ApiResponse({ status: 200, description: 'How many records were removed' })
  async forgetReferralView(@Req() req: Request) {
    const consentId = (req?.headers as Record<string, unknown> | undefined)?.[
      'x-pdpa-consent-id'
    ];
    const { deleted } = await this.userService.forgetReferralView({
      consentId: typeof consentId === 'string' ? consentId : null,
    });
    return { deleted, deletes_on: null, held: 0 };
  }

  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard)
  @TermsAccess('current_required')
  @ApiSecurity('access-token') // Apply the security scheme defined globally
  @ApiBearerAuth() // This directly applies Bearer authentication
  @Put('update-country')
  updateCountry(
    @Body() updateCountryDto: UpdateCountryDto,
    @Req() req: Request,
  ) {
    const user = req['user'] as any;
    const id = user?.sub;
    return this.userService.updateCountry(updateCountryDto, id);
  }

  // ── Account deletion (Google Play policy) ──
  // POST (not DELETE) for both verbs: the mobile client exposes get/post/patch.
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard)
  @TermsAccess('essential')
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Post('account-deletion')
  requestAccountDeletion(@Req() req: Request) {
    const user = req['user'] as any;
    return this.userService.requestAccountDeletion(user?.sub);
  }

  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard)
  @TermsAccess('essential')
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Post('account-deletion/cancel')
  cancelAccountDeletion(@Req() req: Request) {
    const user = req['user'] as any;
    return this.userService.cancelAccountDeletion(user?.sub);
  }

  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard)
  @TermsAccess('essential')
  @ApiSecurity('access-token') // Apply the security scheme defined globally
  @ApiBearerAuth() // This directly applies Bearer authentication
  @Get('profile')
  findOne(@Req() req: Request) {
    const user = req['user'] as any;
    const id = user?.sub;
    return this.userService.findOne({ _id: new Types.ObjectId(id) });
  }

  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard)
  @TermsAccess('current_required')
  @ApiSecurity('access-token') // Apply the security scheme defined globally
  @ApiBearerAuth() // This directly applies Bearer authentication
  @Put('profile')
  async updateProfile(
    @Req() req: Request,
    // @Body() updateUserDto: { data: UpdateUserDto },
    @Body() updateUserDto: UpdateUserDto,
  ) {
    const user = req['user'] as any;
    const id = user?.sub;
    const userData = await this.userService.findOne({
      _id: new Types.ObjectId(id),
    });
    // Self-service update: allowlisted fields only (no mass-assignment of
    // server-controlled trust/financial fields).
    return this.userService.updateProfile(userData._id, updateUserDto);
  }

  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard)
  @TermsAccess('current_required')
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Post('profile/avatar')
  // prod-readiness F11: cap the multipart body size at the multer layer so an
  // authenticated caller cannot exhaust the API heap by streaming a huge
  // "avatar" field (Multer buffers the whole field into memory BEFORE the
  // mimetype check runs). Mirrors the post-upload resolveMaxUploadBytes() cap.
  @UseInterceptors(
    FileInterceptor('avatar', {
      limits: multerLimits({ fileSize: resolveMaxUploadBytes() }),
    }),
  )
  async uploadProfileAvatar(
    @Req() req: Request,
    @UploadedFile() file: Express.Multer.File,
  ) {
    const avatar = await reencodeAvatarUpload(file);

    const user = req['user'] as { sub?: string };
    const id = new Types.ObjectId(user?.sub);
    const updated = await this.userService.uploadProfileAvatar(id, avatar);
    return { avatar_url: updated?.avatar_url ?? '' };
  }

  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard)
  @TermsAccess('essential')
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Get('profile/avatar/stream')
  async streamProfileAvatar(
    @Req() req: Request,
    @Query('ref') ref: string,
    @Res() res: Response,
  ) {
    if (!ref?.trim()) {
      throw new BadRequestException('Avatar ref is required');
    }

    const user = req['user'] as { sub?: string };
    const id = new Types.ObjectId(user?.sub);
    const { stream, contentType } = await this.userService.streamProfileAvatar(
      id,
      ref,
    );
    res.setHeader('Content-Type', contentType);
    stream.pipe(res);
  }

  @UseGuards(AuthAdminGuard, RolesGuard, WebMcpBudgetGuard, RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 60 })
  @ApiSecurity('access-token') // Apply the security scheme defined globally
  @ApiBearerAuth() // This directly applies Bearer authentication
  @Roles('viewer')
  @AdminMcpRead()
  @Get()
  async findAll(
    @Query('limit') limit?: number,
    @Query('page') page?: number,
    @Query('search') search?: string,
    // #1890 — optional launch-market scope (TH/VN/PH/LA). Unsupported values
    // are ignored by the service rather than 400'd: this is a per-param
    // handler, so the global ValidationPipe never sees a DTO metatype here and
    // cannot reject it anyway. Ignoring beats a hard failure on a bookmarked
    // admin URL from before a market was retired.
    @Query('market') market?: string,
    @Req() req?: Request,
    // Founder, 10 Dec 2026: `pending` lists the members whose account
    // deletion is scheduled and not done yet. Unlike `market`, another value
    // is a 400: served as the whole list, a typo would show every member as
    // asking to be deleted. Last, so the positional calls above keep working.
    @Query('deletion') deletion?: string,
  ) {
    if (deletion !== undefined && deletion !== 'pending') {
      throw new BadRequestException('deletion must be "pending".');
    }
    // #5862 R-L7: no scope service is a 403, never head office.
    const access = await requireAdminAccess(this.adminScope, req ?? {});
    if (deletion === 'pending') {
      const pending = await this.userService.findPendingDeletions(
        page,
        limit,
        search,
        market,
        access,
      );
      await recordAdminRead(this.adminActivity, req, {
        action: 'user.list_viewed',
        entity_type: 'user',
        summary: 'Viewed account deletion requests',
        search,
        result: pending,
        market,
      });
      return pending;
    }
    const result = await this.userService.findAll(
      page,
      limit,
      search,
      market,
      access,
    );
    await recordAdminRead(this.adminActivity, req, {
      action: 'user.list_viewed',
      entity_type: 'user',
      summary: 'Viewed customer list',
      search,
      result,
      market,
    });
    return result;
  }

  // DECLARED BEFORE `@Patch(':id')` ON PURPOSE. Nest matches routes in
  // declaration order, so a `locale` path registered after the wildcard would be
  // swallowed by it and every locale sync would hit the profile updater instead.
  //
  // `essential` terms access, not `current_required`: the client syncs the
  // member's language at sign-in, and a member who has not yet accepted the
  // current terms still needs to read the terms screen in their own language.
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard)
  @TermsAccess('essential')
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Patch('locale')
  async updateLocale(@Req() req: Request, @Body() dto: UpdateUserLocaleDto) {
    // Self-scoped: the subject comes from the verified token, never the body, so
    // no caller can rewrite another member's locale.
    const user = req['user'] as { sub?: string };
    const id = user?.sub ?? '';
    const answer = await this.userService.updateLocale(id, dto.locale);
    // #5726 slice 5.6: the app syncs the member's language here at every
    // sign-in, so for an account made minutes ago this is the first moment the
    // server can write to them in it. Started after the write, so the email
    // renders in the language just stored, and not awaited, so a slow mailer
    // never holds up a language change. The service checks the switch, the
    // account's age and that its email is verified; everyone else is a no-op.
    if (id) void this.welcomeAfterLanguageSync(id);
    return answer;
  }

  /** Never throws: the language write has already landed. */
  private async welcomeAfterLanguageSync(userId: string): Promise<void> {
    try {
      await this.welcomeEmail?.sendToFreshMember(userId);
    } catch {
      // Swallowed by design: see the note above.
    }
  }

  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard)
  @TermsAccess('current_required')
  @Patch(':id')
  update(
    @Param('id') _id: string,
    @Body() updateUserDto: UpdateUserDto,
    @Req() req: Request,
  ) {
    // Scope to self: a customer may only edit their OWN record. The `:id`
    // param is ignored (it was an IDOR — any authed user could PATCH any other
    // user by id). Use the verified token subject and the allowlisted path so
    // server-controlled fields can't be mass-assigned either.
    const user = req['user'] as { sub?: string };
    const selfId = new Types.ObjectId(user?.sub);
    return this.userService.updateProfile(selfId, updateUserDto);
  }

  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard)
  @TermsAccess('essential')
  @ApiSecurity('access-token') // Apply the security scheme defined globally
  @ApiBearerAuth() // This directly applies Bearer authentication
  @Get('balance/me/mycashback')
  balanceMyCashback(@Req() req: Request) {
    const user = req['user'] as any;
    const id = user?.sub;
    return this.userService.getBalanceMyCashback(id);
  }

  // V-4: admin-only. Was unguarded — leaked ANY user's cashback balance by
  // ObjectId and doubled as a user-existence oracle.
  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Roles('viewer')
  @Get('balance/me/mycashback/admin/:id')
  async balanceMyCashbackAdmin(@Param('id') id: string, @Req() req: Request) {
    // #5862 R-L7: no scope service is a 403, never head office.
    const access = await requireAdminAccess(this.adminScope, req);
    const result = await this.userService.getBalanceMyCashback(id, access);
    await recordAdminRead(this.adminActivity, req, {
      action: 'user.balance_viewed',
      entity_type: 'user',
      entity_id: id,
      summary: 'Viewed customer MyCashback balance',
      result,
    });
    return result;
  }

  // #810 — claim a MyCashback account by PROVING possession of the contact
  // stored on it. Never infers a link from the caller's own profile fields:
  // that inference is what let a recycled Thai mobile hand one customer
  // another's balance. Routes remain for old-client compatibility, but the
  // service permanently rejects new links from 2 August 2026 before side effects.
  @UseGuards(
    FirebaseAuthGuard,
    TermsAcceptanceGuard,
    MyCashbackLinkingClosedGuard,
  )
  @TermsAccess('essential')
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Post('mycashback/claim/email/request')
  requestMyCashbackEmailClaim(
    @Req() req: Request,
    @Body() dto: RequestMyCashbackEmailClaimDto,
  ) {
    const user = req['user'] as { sub?: string };
    return this.myCashbackClaimService.requestEmailClaim(user?.sub, dto.email);
  }

  @UseGuards(
    FirebaseAuthGuard,
    TermsAcceptanceGuard,
    MyCashbackLinkingClosedGuard,
  )
  @TermsAccess('essential')
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Post('mycashback/claim/email/verify')
  verifyMyCashbackEmailClaim(
    @Req() req: Request,
    @Body() dto: VerifyMyCashbackEmailClaimDto,
  ) {
    const user = req['user'] as { sub?: string };
    return this.myCashbackClaimService.verifyEmailClaim(
      user?.sub,
      dto.email,
      dto.code,
    );
  }

  // Phone claims need no SMS vendor: Firebase already sends the login SMS, so
  // the client verifies there and we check the resulting token's claim.
  @UseGuards(
    FirebaseAuthGuard,
    TermsAcceptanceGuard,
    MyCashbackLinkingClosedGuard,
  )
  @TermsAccess('essential')
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Post('mycashback/claim/phone')
  claimMyCashbackByPhone(
    @Req() req: Request,
    @Body() dto: ClaimMyCashbackByPhoneDto,
  ) {
    const user = req['user'] as { sub?: string };
    return this.myCashbackClaimService.claimByPhoneToken(
      user?.sub,
      dto.idToken,
    );
  }
}
