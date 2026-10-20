/**
 * The buyer token is a credential for the MyCashBack partner API and the
 * withdrawal password is a hash; neither may leave the API, to customers or
 * admins. Callers get the last four token characters so two accounts can be
 * told apart.
 *
 * Rows are read with `lean()`, which returns undeclared legacy fields too, so
 * any other top-level key that names a token, password or secret is dropped
 * as well rather than trusting the schema to be complete.
 */
const CREDENTIAL_KEY = /token|password|secret/i;

export function toPublicMyCashbackRow<T extends object>(
  row: T,
): Omit<T, 'buyerToken' | 'withdrawalPassword'> & {
  buyerTokenPreview?: string;
} {
  const out: Record<string, unknown> = {};
  let token = '';
  for (const [key, value] of Object.entries(row)) {
    if (key === 'buyerToken') {
      token = typeof value === 'string' ? value.trim() : '';
    } else if (key !== 'buyerTokenPreview' && CREDENTIAL_KEY.test(key)) {
      continue;
    } else {
      out[key] = value;
    }
  }
  if (token.length > 4) {
    out.buyerTokenPreview = `…${token.slice(-4)}`;
  } else if (token.length > 0) {
    out.buyerTokenPreview = '…';
  }
  return out as Omit<T, 'buyerToken' | 'withdrawalPassword'> & {
    buyerTokenPreview?: string;
  };
}
