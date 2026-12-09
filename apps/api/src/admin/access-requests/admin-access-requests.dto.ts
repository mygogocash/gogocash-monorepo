import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { Type } from 'class-transformer';

const REQUESTABLE_ROLES = [
  'viewer',
  'support',
  'approver',
  'editor',
  'admin',
  'accountant',
] as const;

const GRANTABLE_ROLES = [
  'viewer',
  'support',
  'approver',
  'superadmin',
  'editor',
  'admin',
  'accountant',
  'super_admin',
] as const;

export class AccessRequestMineDto {
  @IsString()
  @MinLength(1)
  @MaxLength(8192)
  accessToken!: string;
}

export class SubmitAccessRequestDto {
  @IsString()
  @MinLength(1)
  @MaxLength(8192)
  accessToken!: string;

  @IsString()
  @MinLength(10)
  @MaxLength(1000)
  purpose!: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  displayName?: string;

  @IsOptional()
  @IsIn(REQUESTABLE_ROLES)
  requestedRole?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  requestedMarkets?: string[];
}

export class ListAccessRequestsQueryDto {
  @IsOptional()
  @IsIn(['pending', 'approved', 'rejected', 'all'])
  status?: 'pending' | 'approved' | 'rejected' | 'all';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class ApproveAccessRequestDto {
  @IsString()
  @IsIn(GRANTABLE_ROLES)
  role!: string;

  @IsOptional()
  scope?: unknown;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class RejectAccessRequestDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}
