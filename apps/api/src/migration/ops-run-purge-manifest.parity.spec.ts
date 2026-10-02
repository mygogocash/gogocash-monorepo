import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import mongoose from 'mongoose';
import {
  IDENTITY_DOCUMENT_FIELDS,
  buildPurgeUpdate,
  identityDocumentFilter,
  populatedIdentityDocumentFilter,
} from '../../scripts/purge-identity-document-fields';
import { User, UserSchema } from '../user/schemas/user.schema';

/**
 * ops-run ships as a slim image without mongoose or the API schemas, so it
 * carries the D0.5 identity-document purge as a declarative manifest instead of
 * running the API script. Two copies of an irreversible filter can drift, so
 * this spec pins the manifest to what the reviewed API script exports: a
 * manifest that matched more documents, or unset more fields, would destroy
 * data the script never would.
 */
type PurgeManifest = {
  ns: string;
  filter: Record<string, unknown>;
  unset: string[];
};

const MANIFEST_PATH = resolve(
  __dirname,
  '../../../ops-run/manifests/purge-identity-documents.json',
);

function loadManifest(): PurgeManifest {
  return JSON.parse(readFileSync(MANIFEST_PATH, 'utf8')) as PurgeManifest;
}

describe('ops-run purge-identity-documents manifest parity', () => {
  it('given the manifest > then it has exactly the keys ops-run reads', () => {
    expect(Object.keys(loadManifest()).sort()).toEqual([
      'filter',
      'ns',
      'unset',
    ]);
  });

  it('given the manifest filter > then it deep-equals identityDocumentFilter()', () => {
    expect(loadManifest().filter).toEqual(identityDocumentFilter());
  });

  it('given the manifest unset list > then the $unset it builds deep-equals buildPurgeUpdate()', () => {
    const { unset } = loadManifest();
    // ops-run builds `u` exactly this way (apps/ops-run/test/steps.test.ts
    // pins that side), so the two halves together pin the wire update.
    const update = {
      $unset: Object.fromEntries(unset.map((field) => [field, ''])),
    };
    expect(update).toEqual(buildPurgeUpdate());
    expect(unset).toEqual([...IDENTITY_DOCUMENT_FIELDS]);
  });

  it('given the unset list > then the populated count ops-run plans with deep-equals populatedIdentityDocumentFilter()', () => {
    // Informational only (apply never uses it), but the founder approves the
    // irreversible step partly on this number, so it must mean the same thing
    // as the script's "holding a REAL identity number" count.
    const { unset } = loadManifest();
    expect({
      $or: unset.map((field) => ({
        [field]: { $exists: true, $nin: ['', null] },
      })),
    }).toEqual(populatedIdentityDocumentFilter());
  });

  it('given the manifest ns > then it is the collection the API User model writes', () => {
    const UserModel =
      mongoose.models[User.name] ?? mongoose.model(User.name, UserSchema);
    expect(loadManifest().ns).toBe(UserModel.collection.collectionName);
  });
});
