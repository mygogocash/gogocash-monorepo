import {
  PUSH_DEVICE_PLATFORMS,
  PUSH_TRANSPORTS,
  type PushDevicePlatform,
  type PushTransport,
} from '@gogocash/contracts';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  IsUrl,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';

/**
 * The `keys` pair from `PushSubscription.toJSON()`.
 *
 * Both halves are required: `web-push` cannot encrypt a payload without them,
 * so a subscription missing either one is a row that would fail every send.
 */
export class WebPushSubscriptionKeysDto {
  @ApiProperty({ description: 'Client public key (base64url).' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(256)
  p256dh: string;

  @ApiProperty({ description: 'Client auth secret (base64url).' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(256)
  auth: string;
}

export class WebPushSubscriptionDto {
  @ApiProperty({
    description:
      "Push service endpoint: https on the browser's push service (FCM, Mozilla, Apple or Windows push).",
    example: 'https://fcm.googleapis.com/fcm/send/EXAMPLE',
  })
  // A shape check only. The host allowlist (#5862 W-5, web-push-endpoint.ts)
  // is enforced by PushDeviceService at registration and by WebPushAdapter at
  // send time.
  @IsUrl({ protocols: ['https'], require_protocol: true, require_tld: false })
  @MaxLength(2048)
  endpoint: string;

  @ApiPropertyOptional({
    description: 'Browser-set expiry. Usually null.',
    nullable: true,
  })
  @IsOptional()
  @IsInt()
  @Type(() => Number)
  expirationTime?: number | null;

  @ApiProperty({ type: WebPushSubscriptionKeysDto })
  @IsObject()
  @ValidateNested()
  @Type(() => WebPushSubscriptionKeysDto)
  keys: WebPushSubscriptionKeysDto;
}

/**
 * Body of `POST /notifications/devices`.
 *
 * `token` and `subscription` are both optional HERE and required by transport
 * in `PushDeviceService`: the pairing rule ("expo needs a token, web needs a
 * subscription") is conditional on another field, which class-validator cannot
 * express cleanly, and the service must enforce it anyway because it is the
 * thing that decides whether a stored row is deliverable at all.
 *
 * The subject is never in the body — it comes from the verified token in the
 * controller, so no caller can register a device against another member.
 */
export class RegisterPushDeviceDto {
  @ApiProperty({ enum: PUSH_TRANSPORTS })
  @IsIn(PUSH_TRANSPORTS)
  transport: PushTransport;

  @ApiProperty({ enum: PUSH_DEVICE_PLATFORMS })
  @IsIn(PUSH_DEVICE_PLATFORMS)
  platform: PushDevicePlatform;

  @ApiPropertyOptional({
    description: 'Required when transport is expo.',
    example: 'ExponentPushToken[xxxxxxxxxxxxxxxxxxxxxx]',
  })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  token?: string;

  @ApiPropertyOptional({
    type: WebPushSubscriptionDto,
    description: 'Required when transport is web.',
  })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => WebPushSubscriptionDto)
  subscription?: WebPushSubscriptionDto;

  @ApiPropertyOptional({
    description:
      'BCP-47 locale to normalize for this device. Falls back to User.locale.',
    example: 'vi-VN',
  })
  @IsOptional()
  @IsString()
  @MaxLength(35)
  @Matches(/^[A-Za-z]{2,8}(?:[-_][A-Za-z0-9]{1,8})*$/)
  locale?: string;
}
