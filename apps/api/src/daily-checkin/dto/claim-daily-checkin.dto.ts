/**
 * `POST /rewards/daily-checkin/claim` body: always `{}`.
 *
 * Deliberately has no properties. With the global ValidationPipe
 * (`whitelist` + `forbidNonWhitelisted`), any field a client sends — a user
 * id, a day, an amount — is refused with 400 instead of being ignored: the
 * member comes from the session, the day from the server clock and the amount
 * from the server schedule.
 */
export class ClaimDailyCheckinDto {}
