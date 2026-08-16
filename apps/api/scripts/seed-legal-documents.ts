import { createHash } from 'node:crypto';
import { MongoClient } from 'mongodb';
import { currentCookieNoticeMarkdown } from '../../app/src/legal/currentCookieNoticeMarkdown';
import { currentPrivacyNoticeMarkdown } from '../../app/src/legal/currentPrivacyNoticeMarkdown';
import { currentTermsOfServiceMarkdown } from '../../app/src/legal/currentTermsOfServiceMarkdown';
import {
  COOKIE_1_0_CONTENT_SHA256,
  PRIVACY_3_1_CONTENT_SHA256,
  TERMS_2_2_CONTENT_SHA256,
} from '../src/legal-documents/legal-baseline-hashes';

const APPLY = process.argv.includes('--apply');
const TARGET = process.env.LEGAL_SEED_TARGET?.trim();
const ENVIRONMENT = process.env.LEGAL_SEED_ENVIRONMENT?.trim();
const CONFIRMED_TARGET = process.argv
  .find((value) => value.startsWith('--confirm-target='))
  ?.slice('--confirm-target='.length);
const CONFIRMED_ENVIRONMENT = process.argv
  .find((value) => value.startsWith('--confirm-environment='))
  ?.slice('--confirm-environment='.length);
const EFFECTIVE_AT = new Date('2026-08-01T17:00:00.000Z'); // 2 Aug, Bangkok

function canonical(value: string): string {
  return value.replace(/\r\n?/g, '\n').normalize('NFC');
}

function sha256(value: string): string {
  return createHash('sha256').update(canonical(value)).digest('hex');
}

const BASELINES = [
  {
    slug: 'terms-of-service',
    type: 'terms_of_service',
    title: 'Terms of Service / ข้อกำหนดการให้บริการ',
    version: '2.2',
    expectedSha256: TERMS_2_2_CONTENT_SHA256,
    markdown: canonical(currentTermsOfServiceMarkdown),
    navigation: {
      profile: true,
      footer: true,
      label_en: 'Terms of Service',
      label_th: 'ข้อกำหนดการให้บริการ',
      order: 10,
    },
  },
  {
    slug: 'privacy-notice',
    type: 'privacy_notice',
    title: 'Privacy Notice / ประกาศความเป็นส่วนตัว',
    version: '3.1',
    expectedSha256: PRIVACY_3_1_CONTENT_SHA256,
    markdown: canonical(currentPrivacyNoticeMarkdown),
    navigation: {
      profile: true,
      footer: true,
      label_en: 'Privacy Notice',
      label_th: 'ประกาศความเป็นส่วนตัว',
      order: 20,
    },
  },
  {
    // #1877: the web consent banner's inline link targets /legal/cookie-notice,
    // so every environment needs this document seeded to be publishable. The
    // text is a DRAFT pending founder/counsel review — see the header comment
    // on currentCookieNoticeMarkdown before running --apply against production.
    slug: 'cookie-notice',
    type: 'general',
    title: 'Cookies Notice / ประกาศการใช้คุกกี้',
    version: '1.0',
    expectedSha256: COOKIE_1_0_CONTENT_SHA256,
    markdown: canonical(currentCookieNoticeMarkdown),
    navigation: {
      profile: true,
      footer: true,
      label_en: 'Cookies Notice',
      label_th: 'ประกาศการใช้คุกกี้',
      order: 30,
    },
  },
] as const;

async function main() {
  for (const baseline of BASELINES) {
    if (sha256(baseline.markdown) !== baseline.expectedSha256) {
      throw new Error(
        `Refusing ${baseline.slug}: generated legal content hash drifted`,
      );
    }
  }
  const uri = process.env.MONGO_URI?.trim();
  if (!uri) throw new Error('MONGO_URI is required');
  if (!TARGET || !ENVIRONMENT) {
    throw new Error(
      'LEGAL_SEED_TARGET and LEGAL_SEED_ENVIRONMENT are required',
    );
  }
  if (
    APPLY &&
    (CONFIRMED_TARGET !== TARGET || CONFIRMED_ENVIRONMENT !== ENVIRONMENT)
  ) {
    throw new Error(
      'Apply requires exact --confirm-target and --confirm-environment values',
    );
  }
  const client = new MongoClient(uri);
  await client.connect();
  try {
    const db = client.db();
    if (db.databaseName !== TARGET) {
      throw new Error('LEGAL_SEED_TARGET does not match the Mongo database');
    }
    for (const baseline of BASELINES) {
      const contentSha256 = sha256(baseline.markdown);
      // `general` documents carry no singleton_key — the admin create path
      // (LegalDocumentService.createDocument) omits it for them, and their
      // unique slot is the slug itself. Terms and Privacy are the two
      // singletons whose type/singleton_key must be probed for duplicates.
      const singletonKey: string | null =
        baseline.type === 'general' ? null : baseline.type;
      const definitions = await db
        .collection('legal_documents')
        .find({
          // Market variants (`<slug>-<market>`, authorable since #1907) share
          // `type` and `singleton_key` with the base document. This invariant
          // is about the BASE definition, so scope the probe to unmarked rows
          // — otherwise an authored VN variant reads as a duplicate and the
          // seed refuses to run.
          market: { $exists: false },
          $or: [
            { slug: baseline.slug },
            // A `general` type is not unique by design, so probing by type
            // would read every other authored general document as a duplicate
            // of this one — slug is the only invariant a general baseline owns.
            ...(singletonKey
              ? [{ type: baseline.type }, { singleton_key: singletonKey }]
              : []),
          ],
        })
        .toArray();
      if (
        definitions.length > 1 ||
        (definitions.length === 1 &&
          (definitions[0].slug !== baseline.slug ||
            definitions[0].type !== baseline.type ||
            (singletonKey
              ? definitions[0].singleton_key !== singletonKey
              : definitions[0].singleton_key != null) ||
            definitions[0].archived_at !== null))
      ) {
        throw new Error(
          `Refusing ${baseline.slug}: legal document definition invariant mismatch`,
        );
      }
      const existing = await db.collection('legal_document_revisions').findOne({
        slug: baseline.slug,
        version: baseline.version,
      });
      if (existing && definitions.length !== 1) {
        throw new Error(
          `Refusing ${baseline.slug}: revision exists without its definition`,
        );
      }
      if (
        existing &&
        (existing.content_sha256 !== contentSha256 ||
          existing.publication_status !== 'published' ||
          existing.type !== baseline.type ||
          existing.effective_at?.getTime() !== EFFECTIVE_AT.getTime())
      ) {
        throw new Error(
          `Refusing to overwrite ${baseline.slug} ${baseline.version}: existing revision differs`,
        );
      }
      console.log(
        JSON.stringify({
          mode: APPLY ? 'apply' : 'dry-run',
          environment: ENVIRONMENT,
          target: TARGET,
          slug: baseline.slug,
          version: baseline.version,
          content_sha256: contentSha256,
          bytes: Buffer.byteLength(baseline.markdown, 'utf8'),
          action: existing ? 'verified' : 'insert',
        }),
      );
      if (!APPLY || existing) continue;

      const session = client.startSession();
      try {
        await session.withTransaction(async () => {
          await db.collection('legal_documents').updateOne(
            { slug: baseline.slug },
            {
              $setOnInsert: {
                slug: baseline.slug,
                type: baseline.type,
                ...(singletonKey ? { singleton_key: singletonKey } : {}),
                revision: 0,
                archived_at: null,
                createdAt: new Date(),
                updatedAt: new Date(),
              },
            },
            { upsert: true, session },
          );
          await db.collection('legal_document_revisions').insertOne(
            {
              ...baseline,
              effective_at: EFFECTIVE_AT,
              content_sha256: contentSha256,
              publication_status: 'published',
              revision: 1,
              created_by: 'system:baseline-seed',
              updated_by: 'system:baseline-seed',
              published_by: 'system:baseline-seed',
              published_at: EFFECTIVE_AT,
              createdAt: new Date(),
              updatedAt: new Date(),
            },
            { session },
          );
          await db.collection('admin_activity_events').insertOne(
            {
              occurred_at: new Date(),
              actor_type: 'system',
              actor_id: 'system:baseline-seed',
              actor_label: 'Legal baseline seed',
              action: 'legal_document.baseline_seeded',
              entity_type: 'legal_document_revision',
              entity_id: `${baseline.slug}:${baseline.version}`,
              summary: `Seeded legal baseline ${baseline.slug} ${baseline.version}`,
              metadata: {
                environment: ENVIRONMENT,
                target: TARGET,
                slug: baseline.slug,
                type: baseline.type,
                version: baseline.version,
                content_sha256: contentSha256,
              },
            },
            { session },
          );
        });
      } finally {
        await session.endSession();
      }
    }
  } finally {
    await client.close();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : 'Legal seed failed');
  process.exitCode = 1;
});
