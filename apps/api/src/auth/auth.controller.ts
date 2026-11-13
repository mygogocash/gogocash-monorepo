/* eslint-disable prettier/prettier */
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Headers,
  Logger,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  UnauthorizedException,
  UseGuards,
  ValidationPipe,
  Optional,
} from '@nestjs/common';
import { AuthService } from './auth.service';
import {
  ApiBearerAuth,
  ApiBody,
  ApiOperation,
  ApiResponse,
  ApiSecurity,
  ApiTags,
} from '@nestjs/swagger';
import {
  ChangeEmailDto,
  FirebaseIdTokenDto,
  LineAuthDto,
  LinkEmailPasswordDto,
  LinkLineDto,
  MiniPayReauthNonceDto,
  MiniPaySiweDto,
  MiniPaySiweLinkDto,
  MobileAuthCallbackDto,
  MobileAuthHandoffDto,
  ProveCurrentEmailDto,
  ProveCurrentPasswordDto,
  ProveCurrentPhoneDto,
  ProveForPhoneAddDto,
  ProveForSignInAddDto,
  RefreshTokenDto,
  RequestOtpDto,
  SignInAiDto,
  SignInDto,
  SignInFirebaseDto,
  SiweNonceQueryDto,
  TelegramAuthDto,
  TelegramMiniAppDto,
  VerifyOtpDto,
} from './dto/auth.dto';
import { Request } from 'express';
import { FirebaseAuthGuard } from './firebase-auth.guard';
import { EMAIL_OTP_TTL_MINUTES, OtpService } from './otp.service';
import { RateLimitGuard } from './rate-limit.guard';
import { RateLimit } from './rate-limit.decorator';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { Roles } from 'src/admin/roles.decorator';
import { EmailService } from '../email/email.service';
import {
  emailMayHaveBeenDelivered,
  emailUnconfirmedError,
} from '../email/email-delivery-error';
import { AnalyticsService } from 'src/analytics/analytics.service';
import { extractAnalyticsContext } from 'src/analytics/analytics-context';
import { NotificationService } from 'src/notification/notification.service';
import { WelcomeEmailService } from 'src/notification/welcome-email.service';
import { UserService } from 'src/user/user.service';
import { PdpaConsentService } from 'src/pdpa/pdpa-consent.service';
import { CrossmintAuthGuard } from './jwt-auth.guard';
import { isLinkableSocialProvider } from './social-link-policy';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { TermsAccess } from 'src/legal-documents/terms-access.decorator';
import type { AdminV2SignInMethod } from '@gogocash/contracts';
import { MemberSignInService } from 'src/member-sign-in/member-sign-in.service';

// Route-scoped strict validation for the UNAUTHENTICATED OTP endpoints. These
// take `email` straight into a Mongo selector (otp.service `findOne({ email })`),
// so a `{ $gt: "" }` object would be a NoSQL operator injection. `whitelist`
// strips unknown top-level props and the DTO's @IsEmail/@IsString rejects a
// non-string `email` with 400 before any DB call. Scoped to these routes (not a
// global pipe) on purpose: the codebase still has undecorated DTOs that a global
// whitelist pipe would silently empty — see PR#4 review C3/H1 (Phase 1 fix).
const otpBodyValidation = new ValidationPipe({
  transform: true,
  whitelist: true,
});
const PDPA_ACCOUNT_LINK_TIMEOUT_MS = 750;

@ApiTags('Auth')
@Controller('auth')
export class AuthController {
  /** Analytics emits are fire-and-forget; a rejection must be logged, not thrown. */
  private readonly logger = new Logger(AuthController.name);
  constructor(
    private readonly auth: AuthService,
    private readonly otpService: OtpService,
    private readonly emailService: EmailService,
    private readonly analytics: AnalyticsService,
    private readonly notifications: NotificationService,
    private readonly consentService: PdpaConsentService,
    /**
     * Optional so every existing construction of this controller — the module
     * graph aside, there are many in tests — keeps working untouched. A missing
     * service means the referral funnel loses a conversion, never that a
     * sign-in fails.
     */
    @Optional() private readonly users?: UserService,
    /**
     * #3478: the member sign-in log. Optional like `users` above; AuthModule
     * always supplies it (member-sign-in.module.spec.ts). A missing service
     * records nothing, never fails a sign-in.
     */
    @Optional() private readonly memberSignIns?: MemberSignInService,
    /**
     * #5726 slice 5.6: the welcome email, started after an email link that
     * newly verified the address. Optional like the two above; NotificationModule
     * always supplies it. A missing service sends no welcome, never fails a link.
     */
    @Optional() private readonly welcomeEmail?: WelcomeEmailService,
  ) {}

  /**
   * After a session-minting exchange, upsert the ACCOUNT_LINK identity when the
   * client sent X-PDPA-Consent-ID. Never throws — a link failure cannot block auth.
   */
  private async linkPdpaConsentIfPresent(
    req: Request,
    userId?: string,
  ): Promise<void> {
    if (!userId) return;
    const consentId = extractAnalyticsContext(req).consentId;
    if (!consentId) return;
    /*
     * The same pair, used for the referral funnel (B2): this is equally the one
     * moment the server certainly holds an install id and a user id together,
     * so a visitor's rows become a member's here. Fired without awaiting the
     * race below — a funnel conversion must never share a timeout budget with
     * the consent link, which is the one that actually matters to a sign-in.
     */
    void this.users?.convertReferralVisitOnSignIn({
      consentId,
      userAgent:
        typeof req?.headers?.['user-agent'] === 'string'
          ? req.headers['user-agent']
          : null,
      userId,
    });

    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        this.consentService.linkConsentToUser(consentId, userId),
        new Promise<never>((_resolve, reject) => {
          timeout = setTimeout(() => {
            const error = new Error('PDPA account-link write timed out');
            error.name = 'PdpaAccountLinkTimeoutError';
            reject(error);
          }, PDPA_ACCOUNT_LINK_TIMEOUT_MS);
          timeout.unref?.();
        }),
      ]);
    } catch (error: unknown) {
      // Linking is observability plumbing, never auth authority. Wait for its
      // short completion budget so ordinary writes settle before the response,
      // while a hung Mongo call cannot withhold the authenticated session.
      // Never log the account, install id, or upstream message.
      this.logger.warn(
        `PDPA account-link write failed after authentication: ${
          error instanceof Error ? error.name : 'unknown error'
        }`,
      );
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }

  /**
   * PDPA-safe person properties for auth identify/$set.
   * Never includes email, phone_e164, full_name, or username.
   * signup_date is $set_once so re-login cannot overwrite first-seen.
   */
  private buildAuthPersonProperties(input: {
    analyticsCtx: ReturnType<typeof extractAnalyticsContext>;
    authFlow: 'login' | 'register';
    signupSource: string;
    createdAt?: Date | string;
  }): {
    $set: Record<string, unknown>;
    $set_once: Record<string, unknown>;
  } {
    const created =
      input.createdAt instanceof Date
        ? input.createdAt
        : typeof input.createdAt === 'string' && input.createdAt
          ? new Date(input.createdAt)
          : new Date();
    const signupDate = Number.isNaN(created.getTime())
      ? new Date().toISOString().slice(0, 10)
      : created.toISOString().slice(0, 10);

    return {
      $set: {
        locale: input.analyticsCtx.locale,
        region: input.analyticsCtx.region,
        platform: 'api',
        login_state: 'authenticated',
        auth_flow: input.authFlow,
        signup_source: input.signupSource,
      },
      $set_once: {
        signup_date: signupDate,
      },
    };
  }

  /**
   * Sign-in alert. `security.new_sign_in` is `alwaysSend: true`, so unlike every
   * other wired event it ignores the per-user email opt-out — an alert a thief
   * can switch off is not a security control. That makes the occurrence grain the
   * whole ballgame.
   *
   * A sign-in has no natural business identity the way a withdrawal (`_id`) or a
   * conversion (`conversion_id`) does, so the grain below is MANUFACTURED:
   * (user, auth method, UTC day). The mobile app re-authenticates on launch, so a
   * per-request grain would mean one email per app open. One per method per day is
   * the compromise; it does mean a genuine second sign-in from elsewhere later the
   * same day is not alerted. Narrowing that safely needs a stored device/IP
   * fingerprint, which this codebase does not keep.
   *
   * Never throws: losing access to your own money because our mailer is down is
   * strictly worse than a missing alert.
   */
  private async notifyNewSignIn(
    outcome: unknown,
    authMethod: string,
  ): Promise<void> {
    const result = (outcome ?? {}) as {
      user?: { _id?: unknown; provider?: unknown } | null;
      is_new_user?: boolean;
      auth_flow?: string;
    };
    const userId = String(result.user?._id ?? '').trim();
    if (!userId) return;
    // A brand-new account is not a "new sign-in" — the member is looking at the
    // screen that created it, and a breach-shaped warning about their own
    // registration is worse than no email.
    if (result.auth_flow === 'register' || result.is_new_user === true) return;

    const now = new Date().toISOString();
    try {
      await this.notifications.dispatch({
        userId,
        event: 'security.new_sign_in',
        occurrenceId: `${userId}:${authMethod}:${now.slice(0, 10)}`,
        vars: {
          detail: `Signed in with ${String(result.user?.provider ?? '').trim() || authMethod}`,
          // An ISO instant: the copy shows it per locale on the Bangkok clock
          // (#5722). The occurrence key above stays on the UTC day.
          occurredAt: now,
        },
      });
    } catch {
      // Swallowed by design: see the "never throws" note above.
    }
  }

  /**
   * #3478: one sign-in log row for a sign-in or registration that just
   * succeeded (MEMBER_SIGN_IN_LOG_ENABLED). Called beside notifyNewSignIn, not
   * inside it, because that one returns early for a registration. Not
   * awaited: `record` catches its own errors, so the log never delays or
   * fails a sign-in.
   */
  private recordSignIn(
    req: Request,
    outcome: unknown,
    authMethod: AdminV2SignInMethod,
  ): void {
    void this.memberSignIns?.record(req, outcome, authMethod);
  }

  @Post('sign-in')
  @UseGuards(CrossmintAuthGuard)
  @ApiOperation({
    deprecated: true,
    summary: 'Retired legacy sign-in endpoint (always returns 401)',
  })
  @ApiBody({ type: SignInDto })
  @ApiResponse({ status: 401, description: 'Legacy sign-in is disabled' })
  async login(@Body() body: SignInDto) {
    // Defense in depth: the guard rejects before this method and signIn() also
    // rejects if invoked directly by internal code.
    const user = await this.auth.signIn(body);
    return { message: 'Login successful!', user };
  }

  @Post('log-in')
  @UseGuards(RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 20 })
  @ApiBody({ type: SignInFirebaseDto })
  @ApiResponse({ status: 201, description: 'User login successfully' })
  async loginFirebase(@Req() req: Request, @Body() body: SignInFirebaseDto) {
    const authHeader = req.headers.authorization ?? '';
    // Prefer token from Authorization header, fallback to body.token for compatibility
    const token = authHeader.startsWith('Bearer ')
      ? authHeader.slice(7)
      : body.token || null;

    if (!token) {
      throw new UnauthorizedException(
        'Your session is missing. Please sign in again.',
      );
    }

    // Sign in the user
    const user = await this.auth.signInFirebase(token, body, {
      allowPhoneRegistration: false,
    });

    this.recordSignIn(req, user, 'firebase');
    await this.notifyNewSignIn(user, 'firebase');

    // Track login event
    if (user.user?._id) {
      const userId = user.user._id.toString();
      await this.linkPdpaConsentIfPresent(req, userId);
      const analyticsCtx = extractAnalyticsContext(req, {
        userId,
        region: body.country,
      });

      // PDPA: person-property allowlist — never email/phone/name/username.
      // signup_date is $set_once so first-seen is not overwritten on re-login.
      const person = this.buildAuthPersonProperties({
        analyticsCtx,
        authFlow: 'login',
        signupSource: user.user.provider || 'unknown',
        createdAt: (user.user as { createdAt?: Date | string }).createdAt,
      });
      this.analytics
        .capture('user_login', analyticsCtx, {
          auth_provider: user.user.provider || 'unknown',
          ...person,
        })
        .catch((error: unknown) =>
          this.logger.error(
            `Analytics emit failed for user_login: ${
              error instanceof Error ? error.name : 'unknown error'
            }`,
          ),
        );
    }

    return { message: 'Login successful!', ...user };
  }

  /**
   * Rotate an expired backend access JWT. Native clients hit this when the
   * 1d SecureStore token expires; web usually refreshes via Firebase instead.
   */
  @Post('refresh')
  @UseGuards(RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 30 })
  @ApiBody({ type: RefreshTokenDto })
  @ApiOperation({ summary: 'Refresh backend access token' })
  @ApiResponse({ status: 201, description: 'New access + refresh tokens' })
  async refreshSession(@Req() req: Request, @Body() body: RefreshTokenDto) {
    const { userId, ...tokens } = await this.auth.refreshSession(
      body.refresh_token,
    );
    // #1496 — the self-healing half. Every session-MINTING route already
    // links, so the members stuck at deny_reason=missing_row are those whose
    // sessions predate the linking. Refresh is the one route every existing
    // member revisits, so linking here heals the backlog organically on the
    // next token rotation — no backfill required. Same contract as the minting
    // routes: the helper never throws, a link failure cannot block auth.
    await this.linkPdpaConsentIfPresent(req, userId);
    return tokens;
  }

  @Post('register')
  @UseGuards(RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 10 })
  @ApiBody({ type: SignInFirebaseDto })
  @ApiResponse({ status: 201, description: 'User registered successfully' })
  async register(@Req() req: Request, @Body() body: SignInFirebaseDto) {
    const authHeader = req.headers.authorization ?? '';
    // Prefer token from Authorization header, fallback to body.token for compatibility
    const token = authHeader.startsWith('Bearer ')
      ? authHeader.slice(7)
      : body.token || null;

    if (!token) {
      throw new UnauthorizedException(
        'Your session is missing. Please sign in again.',
      );
    }

    // Register/sign in the user
    const user = await this.auth.signInFirebase(token, body, {
      allowPhoneRegistration: true,
      allowPasswordRegistration: true,
    });

    // The sign-in log records registrations too (#3478).
    this.recordSignIn(req, user, 'firebase');
    // Skips itself when auth_flow is 'register'; this endpoint also serves
    // existing members, who do get the alert.
    await this.notifyNewSignIn(user, 'firebase');

    // Track registration event
    if (user.user?._id) {
      const userId = user.user._id.toString();
      await this.linkPdpaConsentIfPresent(req, userId);
      const analyticsCtx = extractAnalyticsContext(req, {
        userId,
        region: body.country,
      });

      // PDPA: person-property allowlist — never email/phone/name/username.
      // signup_date is $set_once so first-seen is not overwritten on re-login.
      const authFlow = user.auth_flow === 'register' ? 'register' : 'login';
      const person = this.buildAuthPersonProperties({
        analyticsCtx,
        authFlow,
        signupSource: user.user.provider || 'unknown',
        createdAt: (user.user as { createdAt?: Date | string }).createdAt,
      });
      if (authFlow === 'register') {
        this.analytics
          .capture('complete_registration', analyticsCtx, {
            auth_provider: user.user.provider || 'unknown',
            referrer_code: body.referral_id,
            ...person,
          })
          .catch((error: unknown) =>
            this.logger.error(
              `Analytics emit failed for complete_registration: ${
                error instanceof Error ? error.name : 'unknown error'
              }`,
            ),
          );
      } else {
        this.analytics
          .capture('user_login', analyticsCtx, {
            auth_provider: user.user.provider || 'unknown',
            ...person,
          })
          .catch((error: unknown) =>
            this.logger.error(
              `Analytics emit failed for user_login: ${
                error instanceof Error ? error.name : 'unknown error'
              }`,
            ),
          );
      }
    }

    return { message: 'Registration successful!', ...user };
  }

  // POST phone-sign-in/eligibility removed: an unauthenticated account-existence
  // oracle with no caller since #1033. See auth.controller.spec.ts for the fence.

  /**
   * Issue a single-use SIWE nonce bound to `address`. Client fetches this
   * before building the EIP-4361 message. The nonce is consumed on
   * `POST /auth/minipay-siwe` only for the same wallet; the collection has a
   * 5-minute TTL so unused ones are pruned.
   */
  @Get('siwe-nonce')
  @UseGuards(RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 20 })
  @ApiResponse({ status: 200, description: 'SIWE nonce issued' })
  async siweNonce(@Query() query: SiweNonceQueryDto) {
    return this.auth.issueSiweNonce(query.address);
  }

  /**
   * MiniPay (Opera) mini-app SIWE sign-in. Accepts the EIP-4361 message body
   * and signature produced by MiniPay's injected wallet; the service verifies
   * the signature recovers the claimed address, upserts a user keyed by the
   * wallet, and returns the same envelope as the Firebase login endpoint.
   */
  @Post('minipay-siwe')
  @UseGuards(RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 10 })
  @ApiBody({ type: MiniPaySiweDto })
  @ApiResponse({ status: 201, description: 'MiniPay SIWE login successful' })
  async loginMiniPaySiwe(@Req() req: Request, @Body() body: MiniPaySiweDto) {
    const user = await this.auth.signInMiniPaySiwe(body);
    this.recordSignIn(req, user, 'minipay');
    await this.notifyNewSignIn(user, 'minipay');
    await this.linkPdpaConsentIfPresent(req, user.user?._id?.toString());
    return { message: 'Login successful!', ...user };
  }

  @Post('log-in/telegram')
  @UseGuards(RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 20 })
  @ApiBody({ type: TelegramAuthDto })
  @ApiResponse({ status: 201, description: 'User login successfully' })
  async loginTelegram(@Req() req: Request, @Body() body: TelegramAuthDto) {
    // The global pipe enforces the signed-field allowlist; AuthService verifies
    // the Telegram HMAC and freshness before any account lookup or mutation.
    const user = await this.auth.signInTelegram(body);
    this.recordSignIn(req, user, 'telegram');
    await this.notifyNewSignIn(user, 'telegram');
    await this.linkPdpaConsentIfPresent(req, user.user?._id?.toString());
    return { message: 'Login successful!', ...user };
  }

  /**
   * Telegram Mini App auto-login. Accepts the raw `initData` query string and
   * verifies it with the WebAppData-keyed HMAC (distinct from the widget's
   * SHA256(bot_token) secret), then returns the same envelope as the widget
   * login. Enables safe in-app auto-login without a separate widget round-trip.
   */
  @Post('log-in/telegram-miniapp')
  @UseGuards(RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 20 })
  @ApiBody({ type: TelegramMiniAppDto })
  @ApiResponse({ status: 201, description: 'User login successfully' })
  async loginTelegramMiniApp(
    @Req() req: Request,
    @Body() body: TelegramMiniAppDto,
  ) {
    const user = await this.auth.signInTelegramMiniApp(
      body.initData,
      body.age_attested,
      {
        terms_version: body.terms_version,
        terms_content_sha256: body.terms_content_sha256,
      },
      body.market,
      body.referral_id,
    );
    this.recordSignIn(req, user, 'telegram_miniapp');
    await this.notifyNewSignIn(user, 'telegram_miniapp');
    await this.linkPdpaConsentIfPresent(req, user.user?._id?.toString());
    return { message: 'Login successful!', ...user };
  }

  /**
   * Account-existence probe for Telegram IDs. Admin-only to prevent
   * unauthenticated enumeration of which Telegram IDs have GoGoCash
   * accounts (which then feeds Telegram-login impersonation attacks).
   */
  @Roles('viewer')
  @Get('check-account-telegram/:id')
  @UseGuards(AuthAdminGuard, RolesGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  async checkAccountTelegram(@Req() req: Request) {
    const id = req.params.id;
    const user = await this.auth.getProfileByTelegramId(id?.toString());
    return Boolean(user);
  }

  /**
   * Link a Firebase-verified phone to the signed-in member. Replacing a
   * different verified phone also needs `reauth_proof` from
   * POST /auth/reauth/phone (#3665). Adding a first phone needs `reauth_proof`
   * from POST /auth/reauth/add-phone while PHONE_ADD_STEP_UP_ENABLED=1 (#3670).
   *
   * Rate-limited per member (#3665): each call verifies a Firebase token and
   * may spend a proof.
   */
  @Post('firebase')
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @TermsAccess('essential')
  @RateLimit({
    windowMs: 60_000,
    max: 10,
    authenticatedPrincipal: { maxPerClient: 30 },
  })
  @ApiSecurity('access-token') // Apply the security scheme defined globally
  @ApiBearerAuth() // This directly applies Bearer authentication
  async authWithFirebase(
    @Req() req: Request,
    @Body() body: FirebaseIdTokenDto,
  ) {
    const user = req['user'] as any;
    const id = user?.sub;
    // const authHeader = req.headers.authorization ?? "";
    // const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null;
    const token = body.idToken ? body.idToken : null;
    if (!token) throw new UnauthorizedException('Missing token');
    return this.auth.verifyPhone(token, id, body.reauth_proof);
  }

  /**
   * #3665 step 1 of changing a phone number: prove the CURRENT number with a
   * fresh text-message code. `idToken` is the Firebase phone sign-in the client
   * just made with that code. Returns a single-use `reauth_proof` (10 minutes)
   * for POST /auth/firebase. The proof is never logged, and only its hash is
   * stored.
   */
  @Post('reauth/phone')
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @TermsAccess('essential')
  @RateLimit({
    windowMs: 60_000,
    max: 5,
    authenticatedPrincipal: { maxPerClient: 30 },
  })
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiBody({ type: ProveCurrentPhoneDto })
  @ApiOperation({
    summary:
      'Prove the current phone number before changing it (single-use proof)',
  })
  @ApiResponse({ status: 201, description: 'Proof issued' })
  async proveCurrentPhone(
    @Req() req: Request,
    @Body() body: ProveCurrentPhoneDto,
  ) {
    const id = (req['user'] as { sub?: string })?.sub ?? '';
    if (!body.idToken) throw new UnauthorizedException('Missing token');
    return this.auth.proveCurrentPhone(body.idToken, id);
  }

  /**
   * #3670 (D19) step 1 of adding a first phone: prove it is you by how you
   * sign in (a fresh password or main Facebook sign-in, a fresh Telegram
   * confirmation through the main Telegram login, a fresh LINE sign-in
   * through the main LINE login, a fresh signature by the main MiniPay
   * wallet over a nonce from POST /auth/reauth/minipay-nonce, or a code to
   * the account's
   * email; a Google member uses the code). Returns a single-use
   * `reauth_proof` (10 minutes) for POST /auth/firebase, which needs it only
   * while PHONE_ADD_STEP_UP_ENABLED=1 or ADD_SIGN_IN_STEP_UP_ENABLED=1. The
   * proof is never logged, and only its hash is stored.
   */
  @Post('reauth/add-phone')
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @TermsAccess('essential')
  @RateLimit({
    windowMs: 60_000,
    max: 5,
    authenticatedPrincipal: { maxPerClient: 30 },
  })
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiBody({ type: ProveForPhoneAddDto })
  @ApiOperation({
    summary: "Prove it's you before adding a phone number (single-use proof)",
  })
  @ApiResponse({ status: 201, description: 'Proof issued' })
  async proveForPhoneAdd(
    @Req() req: Request,
    @Body() body: ProveForPhoneAddDto,
  ) {
    const id = (req['user'] as { sub?: string })?.sub ?? '';
    return this.auth.proveForPhoneAdd({
      userId: id,
      tempToken: body.temp_token,
      firebaseIdToken: body.idToken,
      telegram: body.telegram,
      lineIdToken: body.line_id_token,
      miniPay: body.minipay,
    });
  }

  /**
   * #4417 step 1 of adding any sign-in method: prove it is you by how you
   * sign in (a fresh password, main Facebook or phone sign-up sign-in, a
   * fresh Telegram confirmation through the main Telegram login, a fresh
   * LINE sign-in through the main LINE login, a fresh signature by the main
   * MiniPay wallet, or a
   * code to the account's verified email; a Google member uses the code).
   * Returns a single-use `reauth_proof` (10 minutes) for the one add route
   * named by `purpose`: `phone_add` for POST /auth/firebase, `social_link` for
   * POST /auth/link/social, `email_password_link` for POST
   * /auth/link/email-password, and `line_link`, `telegram_link` and
   * `minipay_link` for the LINE, Telegram and MiniPay links. Those routes need it while
   * ADD_SIGN_IN_STEP_UP_ENABLED=1 (a first phone also while
   * PHONE_ADD_STEP_UP_ENABLED=1). The proof is never logged, and only its
   * hash is stored.
   */
  @Post('reauth/add-sign-in')
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @TermsAccess('essential')
  @RateLimit({
    windowMs: 60_000,
    max: 5,
    authenticatedPrincipal: { maxPerClient: 30 },
  })
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiBody({ type: ProveForSignInAddDto })
  @ApiOperation({
    summary:
      "Prove it's you before adding a sign-in method (single-use proof for one route)",
  })
  @ApiResponse({ status: 201, description: 'Proof issued' })
  async proveForSignInAdd(
    @Req() req: Request,
    @Body() body: ProveForSignInAddDto,
  ) {
    const id = (req['user'] as { sub?: string })?.sub ?? '';
    return this.auth.proveForSignInAdd({
      userId: id,
      purpose: body.purpose,
      tempToken: body.temp_token,
      firebaseIdToken: body.idToken,
      telegram: body.telegram,
      lineIdToken: body.line_id_token,
      miniPay: body.minipay,
    });
  }

  /**
   * #3670 slice 2c: step 1a of a MiniPay "prove it's you": a single-use SIWE
   * nonce bound to the member, the account's main MiniPay wallet and one add
   * purpose, for the `minipay` body of POST /auth/reauth/add-phone
   * (`phone_add`) or POST /auth/reauth/add-sign-in. It lasts five minutes,
   * is issued only while PHONE_ADD_STEP_UP_ENABLED=1 or
   * ADD_SIGN_IN_STEP_UP_ENABLED=1 and only for a member whose main login is
   * a MiniPay wallet, and MiniPay sign-in never accepts it.
   */
  @Post('reauth/minipay-nonce')
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @TermsAccess('essential')
  @RateLimit({
    windowMs: 60_000,
    max: 5,
    authenticatedPrincipal: { maxPerClient: 30 },
  })
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiBody({ type: MiniPayReauthNonceDto })
  @ApiOperation({
    summary:
      "Get a MiniPay sign-in nonce to prove it's you before adding a sign-in method",
  })
  @ApiResponse({ status: 201, description: 'Nonce issued' })
  async issueMiniPayReauthNonce(
    @Req() req: Request,
    @Body() body: MiniPayReauthNonceDto,
  ) {
    const id = (req['user'] as { sub?: string })?.sub ?? '';
    return this.auth.issueMiniPayReauthNonce({
      userId: id,
      purpose: body.purpose,
    });
  }

  @Post('link/email-password')
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @TermsAccess('current_required')
  @RateLimit({ windowMs: 60_000, max: 10 })
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiBody({ type: LinkEmailPasswordDto })
  @ApiOperation({
    summary:
      'Link a verified email and Firebase password to the current member',
  })
  @ApiResponse({ status: 201, description: 'Email linked' })
  async linkEmailPassword(
    @Req() req: Request,
    @Body() body: LinkEmailPasswordDto,
  ) {
    const id = (req['user'] as { sub?: string })?.sub ?? '';
    if (!body.idToken) throw new UnauthorizedException('Missing token');
    if (!body.temp_token) {
      throw new UnauthorizedException('Missing email verification token');
    }
    const { email_newly_verified: newlyVerified, ...answer } =
      await this.auth.linkEmailPassword(
        body.idToken,
        id,
        body.temp_token,
        body.reauth_proof,
      );
    // Started, not awaited: a slow mailer must not hold up the member's link.
    // Only when THIS link verified the address; the answer below is unchanged.
    if (newlyVerified === true) void this.welcomeAfterEmailLink(id);
    return answer;
  }

  /**
   * #5726 slice 5.6: the welcome email after an email link that newly verified
   * the address (behind WELCOME_EMAIL_ENABLED, checked by the service). Never
   * throws, so the caller may leave it running: the link has already landed.
   */
  private async welcomeAfterEmailLink(userId: string): Promise<void> {
    try {
      await this.welcomeEmail?.sendAfterEmailVerified(userId);
    } catch {
      // Swallowed by design: see the note above.
    }
  }

  // ── Change email (#3664) ───────────────────────────────────────────────────
  //
  // Step 1 (either route) proves it is the member and returns a single-use,
  // 10-minute `reauth_proof` (purpose `email_change`). Step 3 spends it with a
  // code to the NEW email. Refusals are 400 with a `code`; proofs, tokens and
  // email addresses are never logged. Rate-limited per member, with a
  // per-client ceiling, like POST /auth/reauth/phone.

  /** #3664 step 1 with a code to the CURRENT email (its OTP temp token). */
  @Post('reauth/email')
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @TermsAccess('current_required')
  @RateLimit({
    windowMs: 60_000,
    max: 5,
    authenticatedPrincipal: { maxPerClient: 30 },
  })
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiBody({ type: ProveCurrentEmailDto })
  @ApiOperation({
    summary:
      'Prove the current email with a fresh code before changing it (single-use proof)',
  })
  @ApiResponse({ status: 201, description: 'Proof issued' })
  async proveCurrentEmail(
    @Req() req: Request,
    @Body() body: ProveCurrentEmailDto,
  ) {
    const id = (req['user'] as { sub?: string })?.sub ?? '';
    return this.auth.proveCurrentEmail(body.temp_token, id);
  }

  /** #3664 step 1 with the account's password (a fresh Firebase sign-in). */
  @Post('reauth/password')
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @TermsAccess('current_required')
  @RateLimit({
    windowMs: 60_000,
    max: 5,
    authenticatedPrincipal: { maxPerClient: 30 },
  })
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiBody({ type: ProveCurrentPasswordDto })
  @ApiOperation({
    summary:
      "Prove it's you with the account's password before changing the email (single-use proof)",
  })
  @ApiResponse({ status: 201, description: 'Proof issued' })
  async provePasswordForEmailChange(
    @Req() req: Request,
    @Body() body: ProveCurrentPasswordDto,
  ) {
    const id = (req['user'] as { sub?: string })?.sub ?? '';
    return this.auth.provePasswordForEmailChange(body.idToken, id);
  }

  /** #3664 step 3: the new email, proven by its own code, on the same account. */
  @Post('email/change')
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @TermsAccess('current_required')
  @RateLimit({
    windowMs: 60_000,
    max: 5,
    authenticatedPrincipal: { maxPerClient: 30 },
  })
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiBody({ type: ChangeEmailDto })
  @ApiOperation({
    summary:
      'Replace the verified email on the current member (needs a step-1 proof)',
  })
  @ApiResponse({ status: 201, description: 'Email changed' })
  async changeEmail(@Req() req: Request, @Body() body: ChangeEmailDto) {
    const id = (req['user'] as { sub?: string })?.sub ?? '';
    // #4430 item 2: the change ends every other session; this device gets a
    // fresh pair in the answer: { user, token, refresh_token }.
    const result = await this.auth.changeEmailKeepingThisSession({
      userId: id,
      tempToken: body.temp_token,
      reauthProof: body.reauth_proof,
      firebaseIdToken: body.idToken,
    });
    // #5179: the change ended every other session in its own write, so this
    // device holds a token the guard refuses until the answer reaches it. The
    // alert starts here but is not awaited: a slow mailer or LINE push must not
    // widen the window in which this device's next request is refused.
    void this.notifyEmailChanged(id);
    return result;
  }

  /**
   * #3664 — tell the member their verified email changed (`alwaysSend`
   * security event: email to the new address, and LINE when linked). Keyed per
   * change, without the address. Never throws, so the caller may leave it
   * running after the answer (#5179): the change has already landed.
   */
  private async notifyEmailChanged(userId: string): Promise<void> {
    const now = new Date().toISOString();
    try {
      await this.notifications.dispatch({
        userId,
        event: 'security.email_changed',
        occurrenceId: `email-change:${userId}:${now}`,
        // An ISO instant, shown per locale on the Bangkok clock (#5722).
        vars: { occurredAt: now },
      });
    } catch {
      // Swallowed by design: see the note above.
    }
  }

  // ── Social account linking (Profile → "Link to your Social Media") ────────
  //
  // All authenticated as an existing member: `Authorization` carries the
  // GoGoCash session (who you are), the body/header carries the provider
  // credential (that you own the identity). None of these mint a session — they
  // attach an identity to the one you already have.

  @Get('social-links')
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard)
  @TermsAccess('essential')
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Linked social identities for the current member' })
  @ApiResponse({ status: 200, description: 'Link + unlink availability flags' })
  async listSocialLinks(@Req() req: Request) {
    const id = (req['user'] as { sub?: string })?.sub ?? '';
    return this.auth.getSocialLinks(id);
  }

  @Post('link/social')
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @TermsAccess('current_required')
  @RateLimit({ windowMs: 60_000, max: 10 })
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiBody({ type: FirebaseIdTokenDto })
  @ApiOperation({ summary: 'Link a Google or Facebook identity' })
  @ApiResponse({ status: 201, description: 'Identity linked' })
  async linkFirebaseSocial(
    @Req() req: Request,
    @Body() body: FirebaseIdTokenDto,
  ) {
    const id = (req['user'] as { sub?: string })?.sub ?? '';
    const token = body.idToken ? body.idToken : null;
    if (!token) throw new UnauthorizedException('Missing token');
    return this.auth.linkFirebaseSocialIdentity(token, id, body.reauth_proof);
  }

  @Post('link/line')
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @TermsAccess('current_required')
  @RateLimit({ windowMs: 60_000, max: 10 })
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiBody({ type: LinkLineDto })
  @ApiOperation({ summary: 'Link a LINE identity' })
  @ApiResponse({ status: 201, description: 'Identity linked' })
  async linkLine(
    @Req() req: Request,
    @Body() body: LinkLineDto,
    // `Authorization` is the GoGoCash session here, so the LINE token needs its
    // own header (the login route, being unauthenticated, could use Bearer).
    @Headers('x-line-access-token') lineAccessToken?: string,
  ) {
    const id = (req['user'] as { sub?: string })?.sub ?? '';
    return this.auth.linkLineIdentity({
      accessToken: lineAccessToken?.trim() || undefined,
      idLine: body.id_line,
      userId: id,
      reauthProof: body.reauth_proof,
    });
  }

  @Post('link/telegram')
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @TermsAccess('current_required')
  @RateLimit({ windowMs: 60_000, max: 10 })
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiBody({ type: TelegramAuthDto })
  @ApiOperation({ summary: 'Link a Telegram identity' })
  @ApiResponse({ status: 201, description: 'Identity linked' })
  async linkTelegram(@Req() req: Request, @Body() body: TelegramAuthDto) {
    const id = (req['user'] as { sub?: string })?.sub ?? '';
    return this.auth.linkTelegramIdentity({
      telegram: body,
      userId: id,
      reauthProof: body.reauth_proof,
    });
  }

  @Delete('link/:provider')
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @TermsAccess('current_required')
  @RateLimit({ windowMs: 60_000, max: 10 })
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Unlink a social identity' })
  @ApiResponse({ status: 200, description: 'Identity unlinked' })
  async unlinkSocial(@Req() req: Request, @Param('provider') provider: string) {
    const id = (req['user'] as { sub?: string })?.sub ?? '';
    const normalized = provider?.trim().toLowerCase() ?? '';
    if (!isLinkableSocialProvider(normalized)) {
      throw new BadRequestException('Unknown sign-in method.');
    }
    return this.auth.unlinkSocialIdentity(id, normalized);
  }

  // ── MiniPay wallet link/unlink (partner identity) ─────────────────────────
  //
  // Sibling to the social link routes above, but on its own SIWE-verified
  // path. MiniPay is a PARTNER provider (see LINKABLE_SOCIAL_PROVIDERS docstring)
  // and its proof shape is EIP-4361, not a Firebase / provider access-token —
  // routing it through the generic link paths would bypass the SIWE nonce and
  // domain-binding checks. See #1060 Phase 11.

  @Post('identities/minipay/link')
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @TermsAccess('current_required')
  @RateLimit({ windowMs: 60_000, max: 10 })
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiBody({ type: MiniPaySiweLinkDto })
  @ApiOperation({ summary: 'Link a MiniPay wallet via SIWE' })
  @ApiResponse({ status: 201, description: 'MiniPay wallet linked' })
  async linkMiniPay(@Req() req: Request, @Body() body: MiniPaySiweLinkDto) {
    const id = (req['user'] as { sub?: string })?.sub ?? '';
    return this.auth.linkMiniPayIdentity(id, body);
  }

  @Delete('identities/minipay')
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @TermsAccess('current_required')
  @RateLimit({ windowMs: 60_000, max: 10 })
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Unlink the MiniPay wallet' })
  @ApiResponse({ status: 200, description: 'MiniPay wallet unlinked' })
  async unlinkMiniPay(@Req() req: Request) {
    const id = (req['user'] as { sub?: string })?.sub ?? '';
    return this.auth.unlinkMiniPayIdentity(id);
  }

  /**
   * Kill switch: PKCE protects a code but does not prove which installed app
   * initiated a claimable custom-scheme callback. Keep this route unavailable
   * until the callback uses verified HTTPS links or device attestation.
   */
  @Post('mobile/init')
  @UseGuards(RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 20 })
  @Header('Cache-Control', 'no-store')
  @Header('Pragma', 'no-cache')
  @ApiOperation({ summary: 'Native browser auth handoff is disabled' })
  @ApiResponse({ status: 404, description: 'Native browser handoff disabled' })
  async initializeMobileAuthHandoff(): Promise<never> {
    throw new NotFoundException(
      'Native browser authentication handoff is disabled.',
    );
  }

  /**
   * Disabled with the same kill switch as /mobile/init. Authentication does
   * not make a private URL scheme exclusive to the legitimate native app.
   */
  @Post('mobile/handoff')
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  @TermsAccess('essential')
  @RateLimit({ windowMs: 60_000, max: 20 })
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Native browser auth handoff is disabled' })
  @ApiResponse({ status: 404, description: 'Native browser handoff disabled' })
  async mintMobileAuthHandoff(
    @Req() req: Request,
    @Body() body: MobileAuthHandoffDto,
  ): Promise<never> {
    void req;
    void body;
    throw new NotFoundException(
      'Native browser authentication handoff is disabled.',
    );
  }

  /**
   * Public exchange remains hard-disabled so a second installed app cannot
   * redeem an auth attempt that it initiated through a claimable URL scheme.
   */
  @Post('mobile/callback')
  @UseGuards(RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 30 })
  @ApiBody({ type: MobileAuthCallbackDto })
  @ApiOperation({
    summary: 'Native browser auth handoff is disabled',
  })
  @ApiResponse({ status: 404, description: 'Native browser handoff disabled' })
  async exchangeMobileAuthHandoff(
    @Body() body: MobileAuthCallbackDto,
  ): Promise<never> {
    void body;
    throw new NotFoundException(
      'Native browser authentication handoff is disabled.',
    );
  }

  /**
   * Internal AI integration: lookup whether an email has an account.
   * Admin-only and only returns existence (no PII) to prevent unauthenticated
   * email enumeration / record dump.
   */
  @Post('log-in/ai')
  @UseGuards(AuthAdminGuard, RolesGuard)
  @Roles('viewer')
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @ApiBody({ type: SignInAiDto })
  @ApiResponse({ status: 201, description: 'Account existence check' })
  async loginAi(@Req() req: Request, @Body() body: SignInAiDto) {
    const user = await this.auth.signInAi(body.email);
    return { exists: Boolean(user) };
  }

  @Post('line-login')
  @UseGuards(RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 10 })
  @ApiBody({ type: LineAuthDto })
  @ApiResponse({ status: 201, description: 'LINE user login successfully' })
  async loginLine(@Req() req: Request, @Body() body: LineAuthDto) {
    // Extract LINE access token from Authorization header for verification
    const authHeader = req.headers.authorization ?? '';
    const accessToken = authHeader.startsWith('Bearer ')
      ? authHeader.slice(7)
      : undefined;

    // Extract temporary OTP token from custom header (set after email OTP verification)
    const tempToken = req.headers['x-otp-token'] as string | undefined;

    const result = await this.auth.signInLine(body, accessToken, tempToken);
    this.recordSignIn(req, result, 'line');
    await this.notifyNewSignIn(result, 'line');
    await this.linkPdpaConsentIfPresent(req, result.user?._id?.toString());
    return { message: 'Login successful!', ...result };
  }

  @Get('check-account-line/:id')
  @UseGuards(RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 20 })
  @ApiResponse({ status: 200, description: 'Check if LINE account exists' })
  async checkAccountLine(@Req() req: Request) {
    const id = req.params.id;
    const user = await this.auth.getProfileByLineId(id?.toString());
    // SECURITY: Only return existence status and minimal data needed for login flow
    // Do not expose full user object to prevent data leakage
    return {
      exists: !!user,
      // Only return email hint if account exists (for UX - show which account to use)
      user: user
        ? {
            hasEmail:
              !!user.email && user.email !== '' && user.email !== 'undefined',
          }
        : null,
    };
  }

  @Post('email/request-otp')
  @UseGuards(RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 5 })
  @ApiBody({ type: RequestOtpDto })
  @ApiResponse({ status: 201, description: 'OTP sent to email successfully' })
  @ApiResponse({
    status: 400,
    description: 'Invalid email or rate limit exceeded',
  })
  async requestOtp(@Body(otpBodyValidation) body: RequestOtpDto) {
    // Generate and send OTP via email
    const otp = await this.otpService.createOtp(body.email);
    try {
      await this.emailService.sendOtp(body.email, otp, EMAIL_OTP_TTL_MINUTES);
    } catch (error) {
      // #5722 slice 1.3b: the code stays either way (nothing here deletes
      // it). When the email may have been delivered, the member is told to
      // look in the inbox first: asking again replaces the code they hold.
      if (emailMayHaveBeenDelivered(error)) {
        throw emailUnconfirmedError({
          carried: 'code',
          check: 'Check your inbox',
          validFor: `${EMAIL_OTP_TTL_MINUTES} minutes`,
          retry: 'try again',
        });
      }
      throw error;
    }

    // SECURITY: Don't leak whether email exists in database
    return {
      message: 'If the email is valid, an OTP code has been sent.',
    };
  }

  @Post('email/verify-otp')
  @UseGuards(RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 10 })
  @ApiBody({ type: VerifyOtpDto })
  @ApiResponse({
    status: 200,
    description: 'OTP verified, temporary token issued',
  })
  @ApiResponse({ status: 401, description: 'Invalid OTP code' })
  async verifyOtp(@Body(otpBodyValidation) body: VerifyOtpDto) {
    // STEP 1: Verify OTP code (business logic in OtpService)
    const isValid = await this.otpService.verifyOtp(body.email, body.otp);

    if (!isValid) {
      // #2217 — expiry is already a 400 from OtpService. Saying "expired"
      // here made a typo read the same as a spent code.
      throw new UnauthorizedException('Invalid OTP code');
    }

    // #5724 slice 3.2: a correct code to this address proves it receives mail,
    // so an undeliverable mark on it (a hard bounce or a complaint) is cleared
    // and member notices to it send again. Best effort: a failed clear never
    // fails the verification, and the log names the error, never the address.
    try {
      await this.users?.clearEmailUndeliverable(body.email);
    } catch (error) {
      this.logger.warn(
        `Undeliverable mark not cleared after a verified code: ${
          error instanceof Error ? error.name : 'unknown error'
        }`,
      );
    }

    // STEP 2: Generate temporary token (5 minutes) for registration
    // No auto-login — frontend uses this token with /line-login to complete signup
    const tempToken = await this.auth.generateTempToken(body.email);

    return {
      verified: true,
      message: 'Email verified successfully',
      temp_token: tempToken,
    };
  }

  /**
   * Sign out every session for the calling account (#1880).
   *
   * Authorization comes from the guard, and the subject comes from the verified
   * token — never from the body. A caller-supplied user id here would be an
   * account-takeover primitive: anyone could sign anyone else out.
   *
   * Revocation takes effect within about a minute, which is the guard's
   * session-version cache TTL. Rate-limited because it is a state-changing
   * authenticated write, and repeated calls are only ever a mistake or an
   * attack — the second increment revokes the token the first one just minted.
   */
  @Post('sign-out-everywhere')
  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard)
  // Deliberately `essential`, not `current_required`. This is the control a
  // member reaches for when their account is compromised; making them accept an
  // updated legal document first would gate a security action behind paperwork
  // at the exact moment it matters most.
  @TermsAccess('essential')
  @RateLimit({ windowMs: 60_000, max: 5 })
  @ApiOperation({ summary: 'Revoke every session for the current account' })
  @ApiResponse({
    status: 201,
    description: 'Every access and refresh token for this account is revoked',
  })
  async signOutEverywhere(@Req() req: Request) {
    const subject = (req as unknown as { user?: { sub?: unknown } }).user?.sub;
    if (typeof subject !== 'string' || !subject.trim()) {
      throw new UnauthorizedException('Invalid session');
    }
    const { session_version } = await this.auth.revokeAllSessions(
      subject.trim(),
    );
    return { session_version, success: true };
  }

  // @Post('sign-out')
  // @ApiResponse({
  //   status: 200,
  //   description: 'Clear cookies and revoke refresh token',
  // })
  // async signOut(
  //   @Headers('cookie') cookie: string,
  //   @Res({ passthrough: true }) res: Response,
  // ) {
  //   const refreshToken = this.extractTokenFromCookie(cookie, 'refresh_token');

  //   if (refreshToken) {
  //     await this.auth.signOut(refreshToken);
  //   }

  //   res.clearCookie('access_token');
  //   res.clearCookie('refresh_token');

  //   return { success: true };
  // }

  // private extractTokenFromCookie(
  //   cookieHeader: string | undefined,
  //   key: string,
  // ) {
  //   if (!cookieHeader) return null;
  //   const cookies = Object.fromEntries(
  //     cookieHeader.split(';').map((c) => c.trim().split('=')),
  //   );
  //   return cookies[key] || null;
  // }
}
