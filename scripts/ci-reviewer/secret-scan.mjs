/** Scan review text for key material. Prefixes are built at runtime. */

/** A letter, a digit, "_" or "-": the characters of one part of a token. */
function isTokenChar(code) {
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code === 45;
}

/**
 * True when the text holds a token of three parts: `head` and token
 * characters, a dot, `head` and token characters, a dot, and at least 8 token
 * characters. That is what the expression `head[t]*\.head[t]*\.[t]{8,}` found.
 * The text is split at its dots and each part is read once: the expression
 * took time in the square of a run of token characters that held `head` again
 * and again.
 */
function holdsTokenShape(text, head) {
  const whole = new RegExp(`^${head}[A-Za-z0-9_-]*$`);
  const parts = text.split('.');
  for (let index = 0; index + 2 < parts.length; index += 1) {
    if (!/^[A-Za-z0-9_-]{8}/.test(parts[index + 2])) continue;
    if (!whole.test(parts[index + 1])) continue;
    // The first part ends in a run of token characters that holds the head.
    const first = parts[index];
    let start = first.length;
    while (start > 0 && isTokenChar(first.charCodeAt(start - 1))) start -= 1;
    if (first.slice(start).includes(head)) return true;
  }
  return false;
}

export function scanTexts(texts, secrets) {
  const prefixes = ['sk-' + 'ant-', 'sk-' + 'ant-api', 'gh' + 'p_', 'gh' + 's_', 'gh' + 'o_', 'github' + '_pat_'];
  const pem = '-----' + 'BEGIN';
  const head = 'ey' + 'J';
  const parts = [];
  for (const text of texts ?? []) {
    if (typeof text === 'string' && text.length > 0) parts.push(text);
  }
  const haystack = parts.join('\n');
  for (const prefix of prefixes) {
    if (haystack.includes(prefix)) return true;
  }
  if (haystack.includes(pem)) return true;
  if (holdsTokenShape(haystack, head)) return true;
  for (const secret of secrets ?? []) {
    if (typeof secret !== 'string' || secret.length < 8) continue;
    if (haystack.includes(secret)) return true;
  }
  return false;
}
