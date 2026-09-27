import { SUPPORT_CHAT_CURSOR_MAX } from '@gogocash/contracts';
import { ApiProperty } from '@nestjs/swagger';
import { IsString, MaxLength, MinLength } from 'class-validator';

/**
 * `POST /support/chat/read`. `through` is a message cursor (e.g. `latest`
 * from the messages page). Its shape is checked by the service so a bad value
 * gets the stable `INVALID_CURSOR` code; the outer bound only caps size.
 */
export class MarkSupportChatReadDto {
  @ApiProperty({ maxLength: SUPPORT_CHAT_CURSOR_MAX })
  @IsString()
  @MinLength(1)
  @MaxLength(256)
  through!: string;
}
