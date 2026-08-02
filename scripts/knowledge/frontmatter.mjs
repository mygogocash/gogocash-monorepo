// Strict OKF v0.1 frontmatter reader. Accepts ONLY the six spec-defined fields
// so a typo fails loudly instead of being silently ignored by a lenient parser.
const FIELDS = new Set(['type', 'title', 'description', 'resource', 'tags', 'timestamp']);

export function parseFrontmatter(source, file) {
  if (!source.startsWith('---\n')) {
    throw new Error(`${file}: missing YAML frontmatter opening fence`);
  }
  const end = source.indexOf('\n---\n', 4);
  if (end === -1) throw new Error(`${file}: unterminated frontmatter`);

  const data = {};
  for (const line of source.slice(4, end).split('\n')) {
    if (line.trim() === '') continue;
    const sep = line.indexOf(':');
    if (sep === -1) throw new Error(`${file}: frontmatter line is not "key: value" — ${line}`);
    const key = line.slice(0, sep).trim();
    if (!FIELDS.has(key)) throw new Error(`${file}: unknown frontmatter field "${key}"`);
    const raw = line.slice(sep + 1).trim();
    data[key] = raw.startsWith('[')
      ? raw.slice(1, -1).split(',').map((v) => v.trim()).filter(Boolean)
      : raw;
  }
  return { data, body: source.slice(end + 5) };
}
