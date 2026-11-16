/**
 * A new error for a failed driver step. It keeps the fixed step text and the
 * driver's `code` (a SQLSTATE, or a Node code such as ENOTFOUND or
 * ERR_TLS_CERT_ALTNAME_INVALID). A server error also keeps pg's fixed
 * `severity` word, the constraint name, and the SQLSTATE class.
 * `@prisma/adapter-pg` maps a server error only when `code`, `message` and
 * `severity` are strings, and it reads the constraint name from `constraint`.
 *
 * It never keeps the driver's message, detail, hint, where, schema, table,
 * column, routine, host, certificate, or cause. A `detail` such as
 * `Key (email)=(...)` holds a row value, so it is dropped. So is a severity
 * that is not one of pg's fixed words.
 *
 * `code` stays readable for a caller that retries on it: 40001 and 40P01.
 * A second pass leaves an error this function already made as it is.
 */
const CODE_SHAPE = /^[A-Za-z0-9_]{1,64}$/;
const SQLSTATE_SHAPE = /^[0-9A-Z]{5}$/;
/** A constraint name. Anything stranger is dropped, not printed. */
const CONSTRAINT_SHAPE = /^[A-Za-z0-9_$]{1,63}$/;
/**
 * The protocol's severity field. These words name a class of server message.
 * They never name a user, a database, a host, or a row.
 */
const SEVERITIES = new Set([
  'ERROR',
  'FATAL',
  'PANIC',
  'WARNING',
  'NOTICE',
  'DEBUG',
  'INFO',
  'LOG',
]);

/** Errors this function made, so a second pass leaves them as they are. */
const redacted = new WeakSet<object>();

function textField(error: unknown, name: string): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  try {
    const value = (error as Record<string, unknown>)[name];
    return typeof value === 'string' ? value : undefined;
  } catch {
    return undefined;
  }
}

export function redactedDriverError(step: string, error: unknown): Error {
  if (typeof error === 'object' && error !== null && redacted.has(error)) {
    return error as Error;
  }
  const rawCode = textField(error, 'code');
  const code =
    rawCode !== undefined && CODE_SHAPE.test(rawCode) ? rawCode : undefined;
  const rawConstraint = textField(error, 'constraint');
  const constraint =
    rawConstraint !== undefined && CONSTRAINT_SHAPE.test(rawConstraint)
      ? rawConstraint
      : undefined;
  const rawSeverity = textField(error, 'severity');
  const severity =
    rawSeverity !== undefined && SEVERITIES.has(rawSeverity)
      ? rawSeverity
      : undefined;
  const sqlstateClass =
    code !== undefined && SQLSTATE_SHAPE.test(code)
      ? code.slice(0, 2)
      : undefined;
  let message = `${step}: ${code ?? 'no code'}`;
  if (sqlstateClass) message += ` (class ${sqlstateClass})`;
  if (constraint) message += `, constraint ${constraint}`;
  const result = new Error(message);
  if (code !== undefined) Object.assign(result, { code });
  if (severity !== undefined) Object.assign(result, { severity });
  if (constraint !== undefined) Object.assign(result, { constraint });
  if (sqlstateClass !== undefined) Object.assign(result, { sqlstateClass });
  redacted.add(result);
  return result;
}
