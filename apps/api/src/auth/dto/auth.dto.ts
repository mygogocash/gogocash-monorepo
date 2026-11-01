import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsIn,
  IsNotEmpty,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import {
  ADD_SIGN_IN_PURPOSES,
  type AddSignInPurpose,
} from '../schemas/reauth-proof.schema';

export class RegistrationTermsEvidenceDto {
  @ApiProperty({ required: false, example: '2.2' })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  @Matches(/^\d+\.\d+(?:\.\d+)?$/)
  terms_version?: string;

  @ApiProperty({ required: false, description: 'SHA-256 of displayed Terms' })
  @IsOptional()
  @IsString()
  @Matches(/^[a-f0-9]{64}$/)
  terms_content_sha256?: string;
}

export class SignInDto {
  @ApiProperty()
  @IsNotEmpty()
  address: string;

  @ApiProperty()
  @IsNotEmpty()
  id_crossmint: string;

  @ApiProperty()
  @IsString()
  email: string;

  @ApiProperty()
  @IsString()
  username?: string;

  @ApiProperty()
  @IsString()
  @IsOptional()
  id_twitter?: string;

  @ApiProperty()
  @IsString()
  @IsOptional()
  referral_id?: string;
}

export class SignInFirebaseDto extends RegistrationTermsEvidenceDto {
  @ApiProperty()
  @IsString()
  @IsOptional()
  address: string;

  @ApiProperty()
  @IsString()
  @IsOptional()
  referral_id: string;

  /**
   * Country preference. Canonical form is ISO-3166-1 alpha-2 ("TH"); the
   * service normalises legacy clients that still send full English names
   * ("Thailand") via `toIso2Server`. We keep the wire format permissive
   * (string up to 64 chars) until the migration burns in and all clients
   * are confirmed sending canonical values, then this becomes `@Length(2,2)`.
   */
  @ApiProperty({
    example: 'TH',
    description: 'ISO-3166-1 alpha-2 country code',
  })
  @IsString()
  @IsOptional()
  @MaxLength(64)
  country?: string;

  /**
   * Launch market the client's region picker resolved to at registration
   * (ISO-2). Server canonicalises via `toMarket` — unlaunched regions and
   * absent values land on the default market, never a rejection. Only read
   * when a NEW account is created; ignored for existing users.
   */
  @ApiProperty({
    required: false,
    example: 'VN',
    description: 'Launch market (ISO-3166-1 alpha-2)',
  })
  @IsString()
  @IsOptional()
  @MaxLength(64)
  market?: string;

  @ApiProperty()
  @IsString()
  @IsOptional()
  provider?: string;

  // Analytics & metadata (optional, will be stripped by whitelist)
  @ApiProperty({ required: false })
  @IsString()
  @IsOptional()
  locale?: string;

  @ApiProperty({ required: false })
  @IsString()
  @IsOptional()
  pathname?: string;

  @ApiProperty({ required: false })
  @IsString()
  @IsOptional()
  posthog_distinct_id?: string;

  @ApiProperty({ required: false })
  @IsString()
  @IsOptional()
  posthog_anonymous_id?: string;

  // Token should NOT be in body - it should be in Authorization header
  // But we accept it here and ignore it for compatibility
  @ApiProperty({ required: false })
  @IsString()
  @IsOptional()
  token?: string;

  /**
   * Thai majority attestation (Terms §3.1). Required for NEW Firebase
   * registrations only — existing users logging in may omit it.
   */
  @ApiProperty({
    required: false,
    description:
      'Client attestation that the registrant is at least 20 years of age. Required when creating a new account.',
  })
  @IsBoolean()
  @IsOptional()
  age_attested?: boolean;
}

export class SignInAiDto {
  // @ApiProperty()
  @IsString()
  @IsNotEmpty()
  email: string;
}

export class TelegramAuthDto extends RegistrationTermsEvidenceDto {
  @ApiProperty({ example: 123456789 })
  @Type(() => Number)
  @IsNumber()
  id: number;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  first_name: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  last_name?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  username?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  photo_url?: string;

  @ApiProperty({ example: 1700000000 })
  @Type(() => Number)
  @IsNumber()
  auth_date: number;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  hash: string;

  /**
   * GoGoCash sibling field — NOT part of Telegram's signed payload. The API
   * strips it before HMAC verification. Required when creating a new account.
   */
  @ApiProperty({
    required: false,
    description:
      'Client attestation that the registrant is at least 20 years of age. Required when creating a new account.',
  })
  @IsBoolean()
  @IsOptional()
  age_attested?: boolean;

  /**
   * GoGoCash sibling field — NOT part of Telegram's signed payload; stripped
   * before HMAC verification. Launch market at registration, see
   * {@link SignInFirebaseDto.market}.
   */
  @ApiProperty({
    required: false,
    example: 'VN',
    description: 'Launch market (ISO-3166-1 alpha-2)',
  })
  @IsString()
  @IsOptional()
  @MaxLength(64)
  market?: string;

  /**
   * GoGoCash sibling field — NOT part of Telegram's signed payload; stripped
   * before HMAC verification. Same wire field as Firebase / LINE; members
   * share six-character codes as well as raw ids.
   */
  @ApiProperty({ description: 'Referral ID', required: false })
  @IsString()
  @IsOptional()
  referral_id?: string;

  /**
   * GoGoCash sibling field, NOT part of Telegram's signed payload; stripped before HMAC verification.
   * #4417: the proof from POST /auth/reauth/add-sign-in for `telegram_link`,
   * needed while ADD_SIGN_IN_STEP_UP_ENABLED=1. Ignored otherwise.
   * The Telegram sign-in route (POST /auth/log-in/telegram) ignores it: the
   * field is stripped before the HMAC.
   */
  @ApiProperty({
    required: false,
    description: 'Proof from POST /auth/reauth/add-sign-in for this link',
  })
  @IsString()
  @IsOptional()
  @MaxLength(128)
  reauth_proof?: string;
}

/**
 * POST /auth/log-in/telegram-miniapp body — the RAW Telegram Mini App
 * `initData` query string (e.g. "user=%7B...%7D&auth_date=...&hash=..."). The
 * server verifies it with the WebAppData-keyed HMAC; do NOT pre-parse it on the
 * client, as the exact bytes are part of the signature check.
 */
export class TelegramMiniAppDto extends RegistrationTermsEvidenceDto {
  @ApiProperty({
    example:
      'query_id=AA...&user=%7B%22id%22%3A1%7D&auth_date=1700000000&hash=abc',
    description: 'Raw Telegram Mini App initData query string',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(8192)
  initData: string;

  @ApiProperty({
    required: false,
    description:
      'Client attestation that the registrant is at least 20 years of age. Required when creating a new account.',
  })
  @IsBoolean()
  @IsOptional()
  age_attested?: boolean;

  /** Launch market at registration, see {@link SignInFirebaseDto.market}. */
  @ApiProperty({
    required: false,
    example: 'VN',
    description: 'Launch market (ISO-3166-1 alpha-2)',
  })
  @IsString()
  @IsOptional()
  @MaxLength(64)
  market?: string;

  /**
   * GoGoCash sibling field — NOT part of Telegram initData. Same wire field
   * as the widget DTO; short codes and raw ids are both accepted.
   */
  @ApiProperty({ description: 'Referral ID', required: false })
  @IsString()
  @IsOptional()
  referral_id?: string;
}

/** POST /auth/firebase body — phone verification idToken after FirebaseAuthGuard. */
export class FirebaseIdTokenDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  idToken: string;

  /**
   * #3665: the proof from POST /auth/reauth/phone, needed when the account
   * already has a verified phone and `idToken` proves a different number.
   * #3670: the `phone_add` proof from POST /auth/reauth/add-phone or
   * /auth/reauth/add-sign-in, needed to add a first phone while
   * PHONE_ADD_STEP_UP_ENABLED=1 or ADD_SIGN_IN_STEP_UP_ENABLED=1.
   * #4417: on POST /auth/link/social, the `social_link` proof from POST
   * /auth/reauth/add-sign-in, needed while ADD_SIGN_IN_STEP_UP_ENABLED=1.
   * Ignored otherwise.
   */
  @ApiProperty({
    required: false,
    description:
      'Proof from POST /auth/reauth/phone (to replace a verified phone), POST /auth/reauth/add-phone or /auth/reauth/add-sign-in (phone_add, a first phone; social_link, POST /auth/link/social)',
  })
  @IsString()
  @IsOptional()
  @MaxLength(128)
  reauth_proof?: string;
}

/**
 * POST /auth/reauth/phone body (#3665). `idToken` is a Firebase phone sign-in
 * made moments ago with a code to the account's CURRENT number.
 */
export class ProveCurrentPhoneDto {
  @ApiProperty({
    description:
      'Firebase ID token from a fresh phone sign-in to the current number',
  })
  @IsString()
  @IsNotEmpty()
  idToken: string;
}

/**
 * #3670 slice 2a: a Telegram Login Widget result, exactly as Telegram hands it
 * to the app (`requestTelegramLogin()` in apps/app/src/auth/telegramLogin.ts).
 * Every field is part of Telegram's signed data, so the app sends them
 * unchanged and adds nothing. Used only inside the "prove it's you" bodies.
 */
export class TelegramReauthDto {
  @ApiProperty({ example: 123456789 })
  @Type(() => Number)
  @IsNumber()
  id: number;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(256)
  first_name: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(256)
  last_name?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(256)
  username?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  photo_url?: string;

  @ApiProperty({ example: 1700000000 })
  @Type(() => Number)
  @IsNumber()
  auth_date: number;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  hash: string;
}

/**
 * #3670 slice 2c: an EIP-4361 (SIWE) message and its `personal_sign`
 * signature, made in MiniPay by the account's main wallet over a nonce from
 * POST /auth/reauth/minipay-nonce, in the shape MiniPay sign-in uses
 * (buildMiniPaySiweMessage in apps/app/src/auth/minipaySiwe.ts). No address
 * field: the server takes the wallet from the account. Used only inside the
 * "prove it's you" bodies.
 */
export class MiniPayReauthDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(4096)
  message: string;

  @ApiProperty({ example: '0x…130 hex chars (65-byte ECDSA)' })
  @IsString()
  @IsNotEmpty()
  @Matches(/^0x[0-9a-fA-F]{130}$/, {
    message: 'signature must be a 0x-prefixed 130-char hex string',
  })
  signature: string;
}

/**
 * POST /auth/reauth/add-phone body (#3670, step 1 of adding a first phone).
 * Send exactly one: `idToken` from a Firebase sign-in made moments ago with
 * the account's own password or its main Facebook login, `temp_token` from
 * POST /auth/email/verify-otp for a code to the account's verified email (a
 * Google member sends that), `telegram` (#3670 slice 2a): the Login Widget
 * result of a fresh confirmation with the account's main Telegram login,
 * `line_id_token` (#3670 slice 2b): the ID token of a fresh LINE login with
 * the account's main LINE login, or `minipay` (#3670 slice 2c): a SIWE
 * message and signature by the account's main MiniPay wallet over a nonce
 * from POST /auth/reauth/minipay-nonce.
 */
export class ProveForPhoneAddDto {
  @ApiProperty({
    required: false,
    description:
      "Firebase ID token from a fresh sign-in with the account's own password or its main Facebook login",
  })
  @IsString()
  @IsOptional()
  @MaxLength(8192)
  idToken?: string;

  @ApiProperty({
    required: false,
    description:
      "Email OTP temp token from POST /auth/email/verify-otp for the account's verified email",
  })
  @IsString()
  @IsOptional()
  @MaxLength(4096)
  temp_token?: string;

  @ApiProperty({
    required: false,
    type: () => TelegramReauthDto,
    description:
      "Telegram Login Widget result from a fresh confirmation with the account's main Telegram login, sent unchanged",
  })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => TelegramReauthDto)
  telegram?: TelegramReauthDto;

  @ApiProperty({
    required: false,
    description:
      "LINE ID token from a LINE login made in the last five minutes with the account's main LINE login (openid scope). Never a LINE access token.",
  })
  @IsString()
  @IsOptional()
  @MaxLength(8192)
  line_id_token?: string;

  @ApiProperty({
    required: false,
    type: () => MiniPayReauthDto,
    description:
      "MiniPay SIWE message and signature by the account's main wallet, over a nonce from POST /auth/reauth/minipay-nonce, made in the last five minutes",
  })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => MiniPayReauthDto)
  minipay?: MiniPayReauthDto;
}

/**
 * POST /auth/reauth/add-sign-in body (#4417, step 1 of adding any sign-in
 * method). `purpose` names the one add route the proof is for. Send exactly
 * one of `idToken` (a Firebase sign-in made moments ago through the account's
 * own password, its main Facebook login, or a phone sign-up's own phone login),
 * `temp_token` (POST /auth/email/verify-otp for a code to the account's
 * verified email; a Google member sends that), `telegram` (#3670 slice 2a:
 * the Login Widget result of a fresh confirmation with the account's main
 * Telegram login), `line_id_token` (#3670 slice 2b: the ID token of a fresh
 * LINE login with the account's main LINE login) and `minipay` (#3670 slice
 * 2c: a SIWE message and signature by the account's main MiniPay wallet over
 * a nonce from POST /auth/reauth/minipay-nonce).
 */
export class ProveForSignInAddDto {
  @ApiProperty({
    enum: [...ADD_SIGN_IN_PURPOSES],
    description:
      'The add route the proof is for: phone_add (POST /auth/firebase), social_link (POST /auth/link/social), email_password_link (POST /auth/link/email-password), line_link (POST /auth/link/line), telegram_link (POST /auth/link/telegram) or minipay_link (POST /auth/identities/minipay/link)',
  })
  @IsString()
  @IsIn([...ADD_SIGN_IN_PURPOSES])
  purpose: AddSignInPurpose;

  @ApiProperty({
    required: false,
    description:
      "Firebase ID token from a fresh sign-in with the account's own password, main Facebook login or phone sign-up login",
  })
  @IsString()
  @IsOptional()
  @MaxLength(8192)
  idToken?: string;

  @ApiProperty({
    required: false,
    description:
      "Email OTP temp token from POST /auth/email/verify-otp for the account's verified email",
  })
  @IsString()
  @IsOptional()
  @MaxLength(4096)
  temp_token?: string;

  @ApiProperty({
    required: false,
    type: () => TelegramReauthDto,
    description:
      "Telegram Login Widget result from a fresh confirmation with the account's main Telegram login, sent unchanged",
  })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => TelegramReauthDto)
  telegram?: TelegramReauthDto;

  @ApiProperty({
    required: false,
    description:
      "LINE ID token from a LINE login made in the last five minutes with the account's main LINE login (openid scope). Never a LINE access token.",
  })
  @IsString()
  @IsOptional()
  @MaxLength(8192)
  line_id_token?: string;

  @ApiProperty({
    required: false,
    type: () => MiniPayReauthDto,
    description:
      "MiniPay SIWE message and signature by the account's main wallet, over a nonce from POST /auth/reauth/minipay-nonce, made in the last five minutes",
  })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => MiniPayReauthDto)
  minipay?: MiniPayReauthDto;
}

/**
 * POST /auth/reauth/minipay-nonce body (#3670 slice 2c): the add route the
 * MiniPay proof is for. The nonce is bound to the member, the account's main
 * MiniPay wallet and this purpose.
 */
export class MiniPayReauthNonceDto {
  @ApiProperty({
    enum: [...ADD_SIGN_IN_PURPOSES],
    description:
      'The add route the proof is for: the purpose then sent to POST /auth/reauth/add-sign-in, or phone_add for POST /auth/reauth/add-phone',
  })
  @IsString()
  @IsIn([...ADD_SIGN_IN_PURPOSES])
  purpose: AddSignInPurpose;
}

/**
 * POST /auth/reauth/email body (#3664, step 1 of changing an email with a code
 * to the CURRENT email). `temp_token` is what POST /auth/email/verify-otp
 * returned for that code.
 */
export class ProveCurrentEmailDto {
  @ApiProperty({
    description:
      'Email OTP temp token from POST /auth/email/verify-otp for the current email',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(4096)
  temp_token: string;
}

/**
 * POST /auth/reauth/password body (#3664, step 1 of changing an email with the
 * account's password). `idToken` is a Firebase password sign-in made moments
 * ago.
 */
export class ProveCurrentPasswordDto {
  @ApiProperty({
    description:
      "Firebase ID token from a fresh sign-in with the account's password",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(8192)
  idToken: string;
}

/**
 * POST /auth/email/change body (#3664, step 3). The GoGoCash session stays in
 * `Authorization`.
 */
export class ChangeEmailDto {
  /**
   * The step-1 proof from POST /auth/reauth/email or /auth/reauth/password.
   * Optional here so a missing proof gets the same refusal as a wrong one.
   */
  @ApiProperty({
    required: false,
    description:
      'Proof from POST /auth/reauth/email or POST /auth/reauth/password',
  })
  @IsString()
  @IsOptional()
  @MaxLength(128)
  reauth_proof?: string;

  @ApiProperty({
    description:
      'Email OTP temp token from POST /auth/email/verify-otp for the NEW email',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(4096)
  temp_token: string;

  /**
   * A Firebase password login for the new email. Required when the account
   * signs in with email and password today, so that sign-in moves to the new
   * address.
   */
  @ApiProperty({
    required: false,
    description: 'Firebase ID token of a password login for the new email',
  })
  @IsString()
  @IsOptional()
  @MaxLength(8192)
  idToken?: string;
}

/**
 * Attach an email + Firebase password credential to the already-authenticated
 * account. The GoGoCash session stays in `Authorization`; `idToken` is the
 * Firebase password user; `temp_token` is the email OTP proof.
 */
export class LinkEmailPasswordDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  idToken: string;

  @ApiProperty({
    description: 'Email OTP temp token from POST /auth/email/verify-otp',
  })
  @IsString()
  @IsNotEmpty()
  temp_token: string;

  /**
   * #4417: the `email_password_link` proof from POST /auth/reauth/add-sign-in,
   * needed while ADD_SIGN_IN_STEP_UP_ENABLED=1. Ignored otherwise.
   */
  @ApiProperty({
    required: false,
    description:
      'Proof from POST /auth/reauth/add-sign-in (purpose email_password_link)',
  })
  @IsString()
  @IsOptional()
  @MaxLength(128)
  reauth_proof?: string;
}

/**
 * Link a LINE identity to the already-authenticated account.
 *
 * Deliberately narrower than {@link LineAuthDto}: linking carries no email,
 * referral or country, so it cannot be used as a side door to change
 * account-level fields that the login path is allowed to set on first sight.
 * The LINE access token travels in the `x-line-access-token` header, because
 * `Authorization` is already carrying the GoGoCash session.
 */
export class LinkLineDto {
  @ApiProperty({ description: 'LINE User ID from LIFF' })
  @IsString()
  @IsNotEmpty()
  id_line: string;

  /**
   * #4417: the proof from POST /auth/reauth/add-sign-in for `line_link`, needed
   * while ADD_SIGN_IN_STEP_UP_ENABLED=1. Ignored otherwise.
   */
  @ApiProperty({
    required: false,
    description: 'Proof from POST /auth/reauth/add-sign-in for this link',
  })
  @IsString()
  @IsOptional()
  @MaxLength(128)
  reauth_proof?: string;
}

/**
 * Query for `GET /auth/siwe-nonce`. The address is required so the issued
 * nonce is bound to one wallet — consuming it with a different Address in the
 * SIWE message must fail.
 */
export class SiweNonceQueryDto {
  @ApiProperty({ example: '0x1234…40 hex chars total' })
  @IsString()
  @IsNotEmpty()
  @Matches(/^0x[0-9a-fA-F]{40}$/, {
    message: 'address must be a 0x-prefixed 40-char hex string',
  })
  address: string;
}

/**
 * MiniPay SIWE (EIP-4361) sign-in payload. The client signs a message of the
 * standard SIWE shape inside MiniPay; the server verifies the signature
 * recovers the claimed address, that `Issued At` is fresh (≤ 5 min old), and
 * that `Nonce:` matches a server-issued single-use record in the
 * `siwenonces` collection bound to the same address.
 */
export class MiniPaySiweDto extends RegistrationTermsEvidenceDto {
  @ApiProperty({ example: '0x1234…40 hex chars total' })
  @IsString()
  @IsNotEmpty()
  @Matches(/^0x[0-9a-fA-F]{40}$/, {
    message: 'address must be a 0x-prefixed 40-char hex string',
  })
  address: string;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(4096)
  message: string;

  @ApiProperty({ example: '0x…130 hex chars (65-byte ECDSA)' })
  @IsString()
  @IsNotEmpty()
  @Matches(/^0x[0-9a-fA-F]{130}$/, {
    message: 'signature must be a 0x-prefixed 130-char hex string',
  })
  signature: string;

  @ApiProperty({ required: false })
  @IsBoolean()
  @IsOptional()
  age_attested?: boolean;

  @ApiProperty({ required: false })
  @IsString()
  @IsOptional()
  referral_id?: string;

  /**
   * Launch market at registration, see {@link SignInFirebaseDto.market}.
   * NOT part of the signed SIWE message — read only when minting an account.
   */
  @ApiProperty({
    required: false,
    example: 'VN',
    description: 'Launch market (ISO-3166-1 alpha-2)',
  })
  @IsString()
  @IsOptional()
  @MaxLength(64)
  market?: string;
}

/**
 * MiniPay SIWE link payload — same message + signature shape as the sign-in
 * DTO, minus the registration-only fields (`age_attested`, `referral_id`)
 * which do not apply when the caller already has a session. See
 * {@link file://../auth.service.ts | linkMiniPayIdentity} (#1060 Phase 11).
 */
export class MiniPaySiweLinkDto {
  @ApiProperty({ example: '0x1234…40 hex chars total' })
  @IsString()
  @IsNotEmpty()
  @Matches(/^0x[0-9a-fA-F]{40}$/, {
    message: 'address must be a 0x-prefixed 40-char hex string',
  })
  address: string;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(4096)
  message: string;

  @ApiProperty({ example: '0x…130 hex chars (65-byte ECDSA)' })
  @IsString()
  @IsNotEmpty()
  @Matches(/^0x[0-9a-fA-F]{130}$/, {
    message: 'signature must be a 0x-prefixed 130-char hex string',
  })
  signature: string;

  /**
   * #4417: the proof from POST /auth/reauth/add-sign-in for `minipay_link`,
   * needed while ADD_SIGN_IN_STEP_UP_ENABLED=1. Ignored otherwise.
   */
  @ApiProperty({
    required: false,
    description: 'Proof from POST /auth/reauth/add-sign-in for this link',
  })
  @IsString()
  @IsOptional()
  @MaxLength(128)
  reauth_proof?: string;
}

export class LineAuthDto extends RegistrationTermsEvidenceDto {
  @ApiProperty({ description: 'LINE User ID from LIFF' })
  @IsString()
  @IsNotEmpty()
  id_line: string;

  @ApiProperty({ description: 'LINE Display Name' })
  @IsString()
  @IsOptional()
  username?: string;

  @ApiProperty({
    description:
      'Ignored. Kept so older app builds that still send it validate; the avatar is taken from the verified LINE profile.',
    required: false,
    deprecated: true,
  })
  @IsString()
  @IsOptional()
  picture_url?: string;

  @ApiProperty({
    description: 'User email for account pairing',
    required: false,
  })
  @IsString()
  @IsOptional()
  @IsEmail()
  email?: string;

  @ApiProperty({ description: 'Referral ID', required: false })
  @IsString()
  @IsOptional()
  referral_id?: string;

  @ApiProperty({ description: 'Country', required: false })
  @IsString()
  @IsOptional()
  country?: string;

  /** Launch market at registration, see {@link SignInFirebaseDto.market}. */
  @ApiProperty({
    required: false,
    example: 'VN',
    description: 'Launch market (ISO-3166-1 alpha-2)',
  })
  @IsString()
  @IsOptional()
  @MaxLength(64)
  market?: string;

  @ApiProperty({
    description: 'Whether email was verified via OTP',
    example: true,
    required: false,
  })
  @IsBoolean()
  @IsOptional()
  email_verified?: boolean;

  @ApiProperty({
    required: false,
    description:
      'Client attestation that the registrant is at least 20 years of age. Required when creating a new account.',
  })
  @IsBoolean()
  @IsOptional()
  age_attested?: boolean;
}

/**
 * DTO for requesting OTP code
 * Used in POST /auth/email/request-otp
 */
export class RequestOtpDto {
  @ApiProperty({
    description: 'User email address',
    example: 'user@example.com',
  })
  @IsEmail({}, { message: 'Please provide a valid email address' })
  @IsNotEmpty({ message: 'Email is required' })
  email: string;
}

/**
 * DTO for verifying OTP code
 * Used in POST /auth/email/verify-otp
 */
export class VerifyOtpDto extends RegistrationTermsEvidenceDto {
  @ApiProperty({
    description: 'User email address',
    example: 'user@example.com',
  })
  @IsEmail({}, { message: 'Please provide a valid email address' })
  @IsNotEmpty({ message: 'Email is required' })
  email: string;

  @ApiProperty({
    description: '6-digit OTP code',
    example: '123456',
    minLength: 6,
    maxLength: 6,
  })
  @IsString()
  @IsNotEmpty({ message: 'OTP code is required' })
  otp: string;

  /** Launch market at registration, see {@link SignInFirebaseDto.market}. */
  @ApiProperty({
    required: false,
    example: 'VN',
    description: 'Launch market (ISO-3166-1 alpha-2)',
  })
  @IsString()
  @IsOptional()
  @MaxLength(64)
  market?: string;
}

/** POST /auth/mobile/handoff — bind a web login to the native PKCE attempt. */
export class MobileAuthHandoffDto {
  @ApiProperty({ description: '32-char hex native initiator state' })
  @IsString()
  @IsNotEmpty()
  @Matches(/^[0-9a-fA-F]{32}$/, {
    message: 'state must be a 32-char hex string',
  })
  state: string;

  @ApiProperty({ description: '43-char base64url SHA-256 PKCE challenge' })
  @IsString()
  @IsNotEmpty()
  @Matches(/^[A-Za-z0-9_-]{43}$/, {
    message: 'code_challenge must be a 43-char base64url string',
  })
  code_challenge: string;
}

/** POST /auth/mobile/callback — redeem a one-time native social handoff. */
export class MobileAuthCallbackDto {
  @ApiProperty({ description: '64-char hex handoff code' })
  @IsString()
  @IsNotEmpty()
  @Matches(/^[0-9a-fA-F]{64}$/, {
    message: 'code must be a 64-char hex string',
  })
  code: string;

  @ApiProperty({ description: '32-char hex CSRF state' })
  @IsString()
  @IsNotEmpty()
  @Matches(/^[0-9a-fA-F]{32}$/, {
    message: 'state must be a 32-char hex string',
  })
  state: string;

  @ApiProperty({ description: '64-char hex native PKCE verifier' })
  @IsString()
  @IsNotEmpty()
  @Matches(/^[0-9a-fA-F]{64}$/, {
    message: 'code_verifier must be a 64-char hex string',
  })
  code_verifier: string;
}

export class RefreshTokenDto {
  @ApiProperty({
    description:
      'Long-lived refresh JWT issued alongside the access token at login',
  })
  @IsString()
  @IsNotEmpty()
  refresh_token: string;
}
