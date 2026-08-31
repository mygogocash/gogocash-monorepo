import { ApiProperty, PartialType } from '@nestjs/swagger';
import { Allow, IsOptional } from 'class-validator';
import { CreateUserDto } from './create-user.dto';

/**
 * Self-service / admin user patch body. Inherits optional validators from
 * CreateUserDto. `consent` and legacy `data` are allowlisted so whitelist mode
 * does not 400 legitimate profile payloads (#46).
 */
export class UpdateUserDto extends PartialType(CreateUserDto) {
  @ApiProperty({ required: false })
  @IsOptional()
  @Allow()
  consent?: Record<string, unknown>;

  /** Legacy `{ data: {...} }` envelope unwrapped in UserService.updateProfile. */
  @ApiProperty({ required: false })
  @IsOptional()
  @Allow()
  data?: Record<string, unknown>;

  /**
   * Withdrawn identity documents. Still accepted on the DTO so an old app
   * build posting them does not 400 the whole profile save under
   * `forbidNonWhitelisted`. They are not on `SELF_EDITABLE_PROFILE_FIELDS`
   * and not on the schema, so they never persist.
   */
  @ApiProperty({ required: false })
  @IsOptional()
  @Allow()
  id_card?: unknown;

  @ApiProperty({ required: false })
  @IsOptional()
  @Allow()
  passport?: unknown;
}
