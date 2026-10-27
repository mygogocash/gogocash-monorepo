import { OmitType } from '@nestjs/swagger';
import { ListAdminActivityQueryDto } from './list-admin-activity-query.dto';

/**
 * #3960: the Platform activity export takes the list's filters and nothing
 * else. `page` and `limit` are refused, because an export is every matching
 * row up to the cap, never one page.
 */
export class ExportAdminActivityQueryDto extends OmitType(
  ListAdminActivityQueryDto,
  ['page', 'limit'] as const,
) {}
