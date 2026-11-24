/** Scan review text for key material. Prefixes are built at runtime. */

export function scanTexts(texts, secrets) {
  const prefixes = ['sk-' + 'ant-', 'sk-' + 'ant-api', 'gh' + 'p_', 'gh' + 's_', 'gh' + 'o_', 'github' + '_pat_'];
  const pem = '-----' + 'BEGIN';
  const head = 'ey' + 'J';
  const jwt = new RegExp(
    `${head}[A-Za-z0-9_-]*\\.${head}[A-Za-z0-9_-]*\\.[A-Za-z0-9_-]{8,}`,
  );
  const parts = [];
  for (const text of texts ?? []) {
    if (typeof text === 'string' && text.length > 0) parts.push(text);
  }
  const haystack = parts.join('\n');
  for (const prefix of prefixes) {
    if (haystack.includes(prefix)) return true;
  }
  if (haystack.includes(pem)) return true;
  if (jwt.test(haystack)) return true;
  for (const secret of secrets ?? []) {
    if (typeof secret !== 'string' || secret.length < 8) continue;
    if (haystack.includes(secret)) return true;
  }
  return false;
}
