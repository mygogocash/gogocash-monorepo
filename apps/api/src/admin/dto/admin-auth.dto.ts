import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUrl,
  MaxLength,
  MinLength,
  ValidateBy,
  ValidateNested,
} from 'class-validator';

/** Minimum admin password length. */
export const ADMIN_PASSWORD_MIN_LENGTH = 8;
/** bcrypt only uses the first 72 UTF-8 bytes of a password. */
export const ADMIN_PASSWORD_MAX_LENGTH = 72;

export function isWithinBcryptPasswordBytes(value: unknown): boolean {
  return (
    typeof value === 'string' &&
    Buffer.byteLength(value, 'utf8') <= ADMIN_PASSWORD_MAX_LENGTH
  );
}

export const MaxBcryptPasswordBytes = () =>
  ValidateBy({
    name: 'maxBcryptPasswordBytes',
    validator: {
      validate: isWithinBcryptPasswordBytes,
      defaultMessage: () =>
        `password must be at most ${ADMIN_PASSWORD_MAX_LENGTH} bytes`,
    },
  });

/**
 * Role ids accepted on invite. Allowlisted (not free-form) so a caller cannot
 * inject an arbitrary string — both for privilege-escalation defence and so the
 * value is safe to interpolate into the invite email. Covers the API vocabulary
 * (viewer/support/approver/superadmin) and the admin-UI vocabulary
 * (super_admin/admin/editor/viewer) the UI sends.
 */
export const INVITABLE_ROLES = [
  'viewer',
  'support',
  'approver',
  'superadmin',
  'super_admin',
  'admin',
  'editor',
  // #4262 / #3113: Super Admin only — assertCanGrantAdminRole refuses Admin.
  'accountant',
] as const;

export const ADMIN_GEO_SCOPE_KINDS = ['hq', 'region', 'country'] as const;

export class AdminGeoScopeDto {
  @ApiProperty({ enum: ADMIN_GEO_SCOPE_KINDS })
  @IsIn(ADMIN_GEO_SCOPE_KINDS as unknown as string[])
  kind: (typeof ADMIN_GEO_SCOPE_KINDS)[number];

  @ApiProperty({ required: false, type: [String] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  regionIds?: string[];

  @ApiProperty({ required: false, type: [String] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  countryCodes?: string[];
}

export class InviteAdminUserDto {
  @ApiProperty()
  @IsEmail()
  @IsNotEmpty()
  email: string;

  @ApiProperty({
    enum: INVITABLE_ROLES,
    description: 'Role id to assign on accept',
  })
  @IsIn(INVITABLE_ROLES as unknown as string[])
  role: string;

  @ApiProperty({ required: false, type: AdminGeoScopeDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => AdminGeoScopeDto)
  scope?: AdminGeoScopeDto;
}

export class AcceptInviteDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  token: string;

  @ApiProperty()
  @IsEmail()
  @IsNotEmpty()
  email: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  username?: string;

  @ApiProperty()
  @IsString()
  @MinLength(ADMIN_PASSWORD_MIN_LENGTH)
  password: string;
}

export class AdminForgotPasswordDto {
  @ApiProperty()
  @IsEmail()
  @IsNotEmpty()
  email: string;
}

/** One closed-beta tester row for GH #1157 batch send. */
export class ClosedBetaInviteRecipientDto {
  @ApiProperty()
  @IsEmail()
  @IsNotEmpty()
  email: string;

  @ApiProperty({ required: false, enum: ['en', 'th'] })
  @IsOptional()
  @IsIn(['en', 'th'])
  locale?: 'en' | 'th';

  @ApiProperty({
    required: false,
    description:
      'Optional User ID chip override. When omitted we look up User by email.',
  })
  @IsOptional()
  @IsString()
  userId?: string;
}

/**
 * Superadmin batch send for the Google Play closed-testing invite email.
 * Template lives in EmailService.sendBetaInvite; this is the operator seam.
 */
export class ClosedBetaInviteDto {
  @ApiProperty({
    description: 'Google Play closed-testing opt-in / join URL (https)',
    example: 'https://play.google.com/apps/testing/co.gogocash.app',
  })
  @IsUrl({ protocols: ['https'], require_protocol: true })
  @IsNotEmpty()
  url: string;

  @ApiProperty({ example: '0.3.1' })
  @IsString()
  @IsNotEmpty()
  appVersion: string;

  @ApiProperty({ type: [ClosedBetaInviteRecipientDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => ClosedBetaInviteRecipientDto)
  recipients: ClosedBetaInviteRecipientDto[];

  @ApiProperty({
    required: false,
    description: 'Resolve chips only — do not call Resend',
  })
  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;
}

/** Self-service display name. Email, role, and markets stay team-admin only. */
export const ADMIN_USERNAME_MIN_LENGTH = 2;
export const ADMIN_USERNAME_MAX_LENGTH = 80;

export class PatchAdminProfileDto {
  @ApiProperty({
    minLength: ADMIN_USERNAME_MIN_LENGTH,
    maxLength: ADMIN_USERNAME_MAX_LENGTH,
  })
  @IsString()
  @IsNotEmpty()
  @MinLength(ADMIN_USERNAME_MIN_LENGTH)
  @MaxLength(ADMIN_USERNAME_MAX_LENGTH)
  username: string;
}

export class ChangeAdminPasswordDto {
  @ApiProperty({ maxLength: ADMIN_PASSWORD_MAX_LENGTH })
  @IsString()
  @IsNotEmpty()
  @MaxLength(ADMIN_PASSWORD_MAX_LENGTH)
  @MaxBcryptPasswordBytes()
  currentPassword: string;

  @ApiProperty({
    minLength: ADMIN_PASSWORD_MIN_LENGTH,
    maxLength: ADMIN_PASSWORD_MAX_LENGTH,
  })
  @IsString()
  @MinLength(ADMIN_PASSWORD_MIN_LENGTH)
  @MaxLength(ADMIN_PASSWORD_MAX_LENGTH)
  @MaxBcryptPasswordBytes()
  password: string;
}

export class AdminResetPasswordDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  token: string;

  @ApiProperty()
  @IsEmail()
  @IsNotEmpty()
  email: string;

  @ApiProperty()
  @IsString()
  @MinLength(ADMIN_PASSWORD_MIN_LENGTH)
  password: string;
}
