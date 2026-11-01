import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayNotEmpty,
  IsArray,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import {
  ADMIN_V2_ROLE_DESCRIPTION_MAX_LENGTH,
  ADMIN_V2_ROLE_LABEL_MAX_LENGTH,
} from '@gogocash/contracts';

/** Body for `POST /admin/roles` (#4262 / BE-11). */
export class CreateAdminRoleDto {
  @ApiProperty({ maxLength: ADMIN_V2_ROLE_LABEL_MAX_LENGTH })
  @IsString()
  @MaxLength(ADMIN_V2_ROLE_LABEL_MAX_LENGTH)
  label: string;

  @ApiPropertyOptional({ maxLength: ADMIN_V2_ROLE_DESCRIPTION_MAX_LENGTH })
  @IsOptional()
  @IsString()
  @MaxLength(ADMIN_V2_ROLE_DESCRIPTION_MAX_LENGTH)
  description?: string;

  @ApiProperty({ type: [String] })
  @IsArray()
  @ArrayNotEmpty()
  @IsString({ each: true })
  permissions: string[];
}

/** Body for `PUT /admin/roles/:id` (#4262 / BE-11). Only sent keys change. */
export class UpdateAdminRoleDto {
  @ApiPropertyOptional({ maxLength: ADMIN_V2_ROLE_LABEL_MAX_LENGTH })
  @IsOptional()
  @IsString()
  @MaxLength(ADMIN_V2_ROLE_LABEL_MAX_LENGTH)
  label?: string;

  @ApiPropertyOptional({ maxLength: ADMIN_V2_ROLE_DESCRIPTION_MAX_LENGTH })
  @IsOptional()
  @IsString()
  @MaxLength(ADMIN_V2_ROLE_DESCRIPTION_MAX_LENGTH)
  description?: string;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayNotEmpty()
  @IsString({ each: true })
  permissions?: string[];
}
