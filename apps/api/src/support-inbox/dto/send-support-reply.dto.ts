import { SUPPORT_STAFF_TEXT_MAX } from '@gogocash/contracts';
import {
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator';

export class SendSupportReplyDto {
  @IsString()
  @MinLength(1)
  @MaxLength(SUPPORT_STAFF_TEXT_MAX)
  body: string;

  /**
   * Generated once per compose and reused on retry. The service claims
   * `out:<threadId>:<client_request_id>` before calling the provider, so a
   * retried request never sends the same reply twice (plan §5.5, T9).
   */
  @IsOptional()
  @IsUUID('4')
  client_request_id?: string;
}
