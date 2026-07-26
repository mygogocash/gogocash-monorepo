import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { filterPublic, loadPublicConcepts } from './resources.js';

const concepts = [
  {
    file: 'knowledge/cashback/offer.md',
    data: { tags: ['audience:public'] },
    body: 'public',
  },
  {
    file: 'knowledge/delivery/legacy-gcp.md',
    data: { tags: ['audience:internal'] },
    body: 'secret',
  },
  {
    file: 'knowledge/surfaces/theme-scope.md',
    data: { tags: [] },
    body: 'untagged',
  },
  {
    file: 'knowledge/ledger/wallet-state.md',
    data: {},
    body: 'no tags key at all',
  },
];

describe('filterPublic', () => {
  it('filterPublic > given a mixed set > then keeps only audience:public', () => {
    assert.deepEqual(
      filterPublic(concepts).map((concept) => concept.file),
      ['knowledge/cashback/offer.md'],
    );
  });

  it('filterPublic > given an audience:internal concept > then drops it', () => {
    assert.equal(
      filterPublic(concepts).some((concept) => concept.file.includes('legacy-gcp')),
      false,
    );
  });

  it('filterPublic > given an untagged concept > then drops it (default deny)', () => {
    assert.deepEqual(filterPublic(concepts.slice(2)), []);
  });
});

describe('loadPublicConcepts', () => {
  let root = '';

  before(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'okf-resources-'));
    await mkdir(path.join(root, 'cashback'), { recursive: true });
    await mkdir(path.join(root, 'delivery'), { recursive: true });

    await writeFile(
      path.join(root, 'index.md'),
      '---\ntype: Index\ntitle: Root\ndescription: Entry point.\ntags: [audience:public]\n---\n# Root\n\nindex body\n',
      'utf8',
    );
    await writeFile(
      path.join(root, 'cashback', 'offer.md'),
      '---\ntype: Policy\ntitle: Offer\ndescription: Cashback offer shape.\ntags: [audience:public, cashback]\n---\n# Offer\n\npublic body\n',
      'utf8',
    );
    await writeFile(
      path.join(root, 'delivery', 'legacy-gcp.md'),
      '---\ntype: Environment\ntitle: Legacy GCP\ndescription: Internal only.\ntags: [audience:internal]\n---\n# Legacy\n\nsecret body\n',
      'utf8',
    );
    await writeFile(
      path.join(root, 'untagged.md'),
      '---\ntype: Policy\ntitle: Untagged\n---\n# Untagged\n\nno audience tag\n',
      'utf8',
    );
    await writeFile(path.join(root, 'notes.txt'), 'not markdown\n', 'utf8');
  });

  after(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('loadPublicConcepts > given a mixed tree > then returns only public concepts, sorted', async () => {
    const loaded = await loadPublicConcepts(root);

    assert.deepEqual(
      loaded.map((concept) => concept.uri),
      ['okf:///cashback/offer.md', 'okf:///index.md'],
    );
  });

  it('loadPublicConcepts > given a public concept > then exposes title, description and body', async () => {
    const loaded = await loadPublicConcepts(root);
    const offer = loaded.find((concept) => concept.uri.endsWith('offer.md'));

    assert.ok(offer);
    assert.equal(offer.title, 'Offer');
    assert.equal(offer.description, 'Cashback offer shape.');
    assert.equal(offer.source, '# Offer\n\npublic body\n');
    assert.equal(
      path.resolve(process.cwd(), offer.file),
      path.join(root, 'cashback', 'offer.md'),
    );
  });

  it('loadPublicConcepts > given internal or untagged files > then never returns their body', async () => {
    const loaded = await loadPublicConcepts(root);
    const serialised = JSON.stringify(loaded);

    assert.doesNotMatch(serialised, /secret body/);
    assert.doesNotMatch(serialised, /no audience tag/);
    assert.doesNotMatch(serialised, /internal/i);
  });
});
