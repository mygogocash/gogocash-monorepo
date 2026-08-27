export const COMPARE_ENABLED_ENV = 'COMPARE_ENABLED';

/**
 * #2122 — GoGoCompare ships dark. Only the literal `"1"` opens `POST /compare/rank`.
 * Read at request time so flipping the env does not require a new deploy image.
 */
export function isCompareEnabled(
  env: NodeJS.Dict<string> = process.env,
): boolean {
  return env[COMPARE_ENABLED_ENV] === '1';
}
