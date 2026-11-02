import { ApiProperty } from '@nestjs/swagger';
import { Allow } from 'class-validator';

/**
 * #4336 slice A: `GET /admin/member-merges/preview` query. The two keys are
 * allowed here so the global pipe still refuses any other key; their values
 * are checked once in MemberMergePreviewService, so a missing, repeated or
 * malformed id answers 400 `ADMIN_V2_MEMBER_MERGE_BAD_ID_MESSAGE` a single
 * time, as the admin mock does, and never a list of class-validator messages.
 */
export class MemberMergePreviewQueryDto {
  @ApiProperty({
    description: 'The member ID of the profile the admin started from.',
    pattern: '^[0-9a-fA-F]{24}$',
  })
  @Allow()
  userId?: unknown;

  @ApiProperty({
    description: 'The member ID of the account found by the lookup.',
    pattern: '^[0-9a-fA-F]{24}$',
  })
  @Allow()
  otherUserId?: unknown;
}
