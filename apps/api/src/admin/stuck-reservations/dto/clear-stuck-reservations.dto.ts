import { ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsOptional, IsString } from 'class-validator';

/**
 * Same ceiling as the sweep's own `MAX_BATCH`
 * (stuck-mint-reservation-alert.service.ts): a single clear request should
 * never be able to touch more rows than a single sweep pass could ever have
 * alerted on in the first place.
 */
export const MAX_CLEAR_BATCH = 200;

/**
 * BLOCKER 2 (final whole-branch review): the controller previously typed this
 * body as an inline object literal (`{ reservation_ids?: string[] }`).
 * NestJS's global `ValidationPipe` (main.ts) needs a class metatype to run
 * class-validator at all — an inline type is skipped entirely, so
 * `Array.isArray` alone accepted an array of anything, and each element went
 * straight into `findOne({ _id: id })` / `updateOne({ _id: id })` on a
 * money-path write. A body like `{"reservation_ids":[{"$gt":""}]}` could
 * select an arbitrary reservation and write an audit row whose `entity_id` is
 * an object instead of an id, defeating the audit trail the endpoint exists
 * to provide. A real class DTO restores validation.
 */
export class ClearStuckReservationsDto {
  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_CLEAR_BATCH)
  @IsString({ each: true })
  reservation_ids?: string[];
}
