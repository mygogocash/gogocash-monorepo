import { HOME_FEED_CURSOR_MAX_LENGTH } from '@gogocash/contracts';
import { IsOptional, IsString, Matches, MaxLength } from 'class-validator';

/**
 * `GET /offer/home-feed` query ("More from GoGoCash", plan D9).
 *
 * The global ValidationPipe (`transform + whitelist + forbidNonWhitelisted`)
 * makes this class the query allowlist: any other key is a 400, and so is a
 * repeated key, because Express parses it as an array and `@IsString` refuses
 * arrays. Each value is length-bounded before the service reads it.
 *
 * - `country`: any spelling the app or a partner sends (ISO-2 or an English
 *   name), canonicalised by the service. Same bound as `/explore`.
 * - `cursor`: the opaque base64url cursor from a previous page. The character
 *   set and length are checked here; the strict decode (JSON shape, version,
 *   offset range) is `decodeHomeFeedCursor`, and a failure is also a 400.
 * - `limit`: clamped into 1..30 by `clampHomeFeedLimit`, which gives the
 *   default of 20 to anything that is not an integer. Bounded here only so an
 *   oversized value never reaches the parser.
 */
export class HomeFeedQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(60)
  country?: string;

  @IsOptional()
  @IsString()
  @MaxLength(HOME_FEED_CURSOR_MAX_LENGTH)
  @Matches(/^[A-Za-z0-9_-]+$/)
  cursor?: string;

  @IsOptional()
  @IsString()
  @MaxLength(6)
  limit?: string;
}
