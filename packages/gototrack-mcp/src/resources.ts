// Audience gate for OKF concepts exposed over MCP. Default-deny: a concept
// without an explicit audience:public tag is never listed. Frontmatter is
// parsed by hand — OKF v0.1 has a fixed, tiny field set, and the monorepo
// takes no new dependencies on the money path.
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

const PUBLIC_TAG = 'audience:public';

export type ConceptInput = {
  file: string;
  data: { tags?: string[]; title?: string; description?: string };
  body: string;
};

export type PublicConcept = {
  uri: string;
  file: string;
  title: string;
  description: string;
  source: string;
};

export function filterPublic<T extends ConceptInput>(concepts: T[]): T[] {
  return concepts.filter((concept) =>
    (concept.data.tags ?? []).includes(PUBLIC_TAG),
  );
}

async function findMarkdownFiles(root: string): Promise<string[]> {
  const files: string[] = [];

  async function walk(dir: string) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.name.endsWith('.md')) {
        files.push(full);
      }
    }
  }

  await walk(root);
  // readdir order is not guaranteed across filesystems; resource listings must
  // be deterministic.
  return files.sort();
}

function parseConcept(source: string): { data: ConceptInput['data']; body: string } | null {
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(source);
  if (!match) {
    return null;
  }

  const data: ConceptInput['data'] = {};
  for (const line of (match[1] ?? '').split('\n')) {
    const separator = line.indexOf(':');
    if (separator === -1) {
      continue;
    }
    const key = line.slice(0, separator).trim();
    const raw = line.slice(separator + 1).trim();
    if (key === 'tags') {
      data.tags = raw
        .replace(/^\[/, '')
        .replace(/\]$/, '')
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean);
    } else if (key === 'title' || key === 'description') {
      data[key] = raw;
    }
  }

  return { data, body: match[2] ?? '' };
}

export async function loadPublicConcepts(
  root: string,
): Promise<PublicConcept[]> {
  const files = await findMarkdownFiles(root);
  const concepts: Array<ConceptInput & { absolute: string }> = [];

  for (const absolute of files) {
    const parsed = parseConcept(await readFile(absolute, 'utf8'));
    // A file without parseable frontmatter carries no audience tag, so it is
    // denied by the same default-deny rule.
    if (!parsed) {
      continue;
    }
    concepts.push({
      absolute,
      file: path.relative(process.cwd(), absolute),
      data: parsed.data,
      body: parsed.body,
    });
  }

  return filterPublic(concepts).map((concept) => {
    const relative = path
      .relative(root, concept.absolute)
      .split(path.sep)
      .join('/');
    return {
      uri: `okf:///${relative}`,
      file: concept.file,
      title: concept.data.title ?? relative,
      description: concept.data.description ?? '',
      source: concept.body,
    };
  });
}
