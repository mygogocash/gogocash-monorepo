/** Scan review text for key material. Prefixes are built at runtime. */

export function scanTexts(texts, secrets) {
  const prefixes = ['sk-' + 'ant-', 'sk-' + 'ant-api'];
  const parts = [];
  for (const text of texts ?? []) {
    if (typeof text === 'string' && text.length > 0) parts.push(text);
  }
  const haystack = parts.join('\n');
  for (const prefix of prefixes) {
    if (haystack.includes(prefix)) return true;
  }
  for (const secret of secrets ?? []) {
    if (typeof secret !== 'string' || secret.length < 8) continue;
    if (haystack.includes(secret)) return true;
  }
  return false;
}
