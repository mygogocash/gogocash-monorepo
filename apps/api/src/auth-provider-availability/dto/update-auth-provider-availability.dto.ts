import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsBoolean, IsOptional, ValidateNested } from 'class-validator';

/**
 * Providers for one platform. Every field optional and every field a strict
 * boolean: an absent provider means "leave the recorded opinion alone", which
 * is what makes this a delta rather than a whole-matrix overwrite.
 *
 * `@IsBoolean` rather than a coercing transform on purpose. The string "false"
 * is truthy in JavaScript, so coercion would turn a provider ON for an admin
 * who believed they had switched it off.
 */
export class PlatformProviderAvailabilityDto {
  @ApiPropertyOptional({ description: 'Sign in with Apple' })
  @IsOptional()
  @IsBoolean()
  apple?: boolean;

  @ApiPropertyOptional({ description: 'Google sign-in' })
  @IsOptional()
  @IsBoolean()
  google?: boolean;

  @ApiPropertyOptional({ description: 'Facebook sign-in' })
  @IsOptional()
  @IsBoolean()
  facebook?: boolean;

  @ApiPropertyOptional({ description: 'LINE sign-in' })
  @IsOptional()
  @IsBoolean()
  line?: boolean;

  @ApiPropertyOptional({ description: 'Telegram sign-in' })
  @IsOptional()
  @IsBoolean()
  telegram?: boolean;
}

/**
 * The admin's requested change to the matrix.
 *
 * Platforms and providers are named fields rather than an open record so that
 * `forbidNonWhitelisted` rejects a key this build does not know. The service
 * filters unknown keys again before writing — the DTO guards the boundary, the
 * service guards the write, and neither relies on the other having run.
 */
export class UpdateAuthProviderAvailabilityDto {
  @ApiPropertyOptional({ type: PlatformProviderAvailabilityDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => PlatformProviderAvailabilityDto)
  ios?: PlatformProviderAvailabilityDto;

  @ApiPropertyOptional({ type: PlatformProviderAvailabilityDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => PlatformProviderAvailabilityDto)
  android?: PlatformProviderAvailabilityDto;

  @ApiPropertyOptional({ type: PlatformProviderAvailabilityDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => PlatformProviderAvailabilityDto)
  web?: PlatformProviderAvailabilityDto;

  @ApiPropertyOptional({ type: PlatformProviderAvailabilityDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => PlatformProviderAvailabilityDto)
  miniapp?: PlatformProviderAvailabilityDto;
}
