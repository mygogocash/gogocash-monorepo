import {
  SUPPORT_CHAT_MEMBER_SEND_KINDS,
  SUPPORT_CONTEXT_TYPES,
  SUPPORT_SELF_SERVE_OUTCOMES,
  SUPPORT_TOPICS,
  type SupportChatMemberSendKind,
  type SupportContextType,
  type SupportSelfServeOutcome,
  type SupportTopic,
} from '@gogocash/contracts';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsMongoId,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  ValidateNested,
} from 'class-validator';

/**
 * Loose outer bound on the raw body so an oversized request is refused before
 * any work. The real rule — 1..2000 characters AFTER NFC + control/bidi
 * stripping (D-14) — is enforced by the service with the stable codes
 * `MESSAGE_EMPTY` / `MESSAGE_TOO_LONG`, never a silent clip.
 */
const RAW_BODY_MAX = 8000;

class SupportChatContextRefDto {
  @ApiProperty({ enum: SUPPORT_CONTEXT_TYPES })
  @IsIn(SUPPORT_CONTEXT_TYPES)
  type!: SupportContextType;

  @ApiProperty({ description: 'Id of the member’s own claim or withdrawal.' })
  @IsMongoId()
  ref_id!: string;
}

/**
 * `POST /support/chat/messages`. Which optional fields must be present
 * depends on `kind`; a mismatch is 400 `KIND_FIELDS_MISMATCH` from the
 * service. No field names a thread or a user: the thread is always the
 * signed-in member's own.
 */
export class SendMemberSupportMessageDto {
  @ApiProperty({
    description:
      'UUIDv4 generated once per message and reused on every retry (idempotency key).',
  })
  @IsUUID('4')
  client_message_id!: string;

  @ApiProperty({ enum: SUPPORT_CHAT_MEMBER_SEND_KINDS })
  @IsIn(SUPPORT_CHAT_MEMBER_SEND_KINDS)
  kind!: SupportChatMemberSendKind;

  @ApiPropertyOptional({ maxLength: 2000 })
  @IsOptional()
  @IsString()
  @MaxLength(RAW_BODY_MAX)
  body?: string;

  @ApiPropertyOptional({ enum: SUPPORT_TOPICS })
  @IsOptional()
  @IsIn(SUPPORT_TOPICS)
  topic?: SupportTopic;

  @ApiPropertyOptional({ type: SupportChatContextRefDto })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => SupportChatContextRefDto)
  context?: SupportChatContextRefDto;

  @ApiPropertyOptional({ enum: SUPPORT_SELF_SERVE_OUTCOMES })
  @IsOptional()
  @IsIn(SUPPORT_SELF_SERVE_OUTCOMES)
  outcome?: SupportSelfServeOutcome;

  /** Images (S15). Refused with 404 `ATTACHMENTS_DISABLED` until then. */
  @ApiPropertyOptional({ type: [String], maxItems: 3 })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(3)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  attachment_ids?: string[];
}
