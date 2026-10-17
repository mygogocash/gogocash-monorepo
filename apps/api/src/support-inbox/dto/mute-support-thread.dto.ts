import { IsISO8601, Matches, ValidateIf } from 'class-validator';

/**
 * `POST /admin/customer-inbox/:threadId/mute` (S14, T7).
 *
 * `until` is an ISO-8601 instant with an explicit zone (`Z` or `±hh:mm`), so
 * a staff member's local clock can never shift it. The service also requires
 * it to be in the future and at most 30 days out. `null` lifts the mute.
 */
export class MuteSupportThreadDto {
  @ValidateIf((_body: unknown, value: unknown) => value !== null)
  @IsISO8601({ strict: true })
  @Matches(/(?:Z|[+-]\d{2}:\d{2})$/, {
    message: 'until must carry a time zone (Z or +hh:mm).',
  })
  until: string | null;
}
