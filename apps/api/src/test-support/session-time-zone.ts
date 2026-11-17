/**
 * The session time zones the Prisma row adapters are checked under: the
 * server's own default (UTC), one zone ahead of UTC and one behind it.
 */
export const SESSION_TIME_ZONES = [
  'UTC',
  'Asia/Bangkok',
  'America/New_York',
] as const;

/**
 * Runs `run` with every connection `pg` opens in the meantime starting in
 * `zone`: `pg` reads `PGOPTIONS` into the startup packet's `options`, so the
 * zone belongs to the connection and no `SET` is ever sent on a pooled one
 * (nothing can leak into a connection another test uses). The variable is put
 * back when `run` ends. Build the pools inside `run`, and use them only inside
 * it, so a connection that is opened again still starts in the zone.
 */
export async function withSessionTimeZone<T>(
  zone: string,
  run: () => Promise<T>,
): Promise<T> {
  const before = process.env.PGOPTIONS;
  process.env.PGOPTIONS = `-c TimeZone=${zone}`;
  try {
    return await run();
  } finally {
    if (before === undefined) delete process.env.PGOPTIONS;
    else process.env.PGOPTIONS = before;
  }
}
