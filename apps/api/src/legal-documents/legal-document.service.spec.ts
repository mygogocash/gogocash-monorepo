import { Types } from 'mongoose';
import type { UserReadPort } from 'src/user/user-read.port';
import {
  assertLegalMarkdown,
  canonicalizeLegalMarkdown,
  evaluateTermsAcceptance,
  isSafeLegalSlug,
  isSafeLegalVersion,
  legalContentSha256,
  registrationAcceptanceDecision,
  LegalDocumentService,
} from './legal-document.service';
import { LEGAL_TERMS_NOT_PUBLISHED } from './legal-availability-readiness';
import {
  PRIVACY_3_1_CONTENT_SHA256,
  TERMS_2_2_CONTENT_SHA256,
} from './legal-baseline-hashes';
import { legalMarketForSlug } from './legal-locales';

/** A chainable Mongoose query stand-in: select/sort return it, lean resolves. */
function termsQuery(row: unknown) {
  const query: Record<string, jest.Mock> = {};
  query.select = jest.fn().mockReturnValue(query);
  query.sort = jest.fn().mockReturnValue(query);
  query.lean = jest.fn().mockResolvedValue(row);
  return query;
}

describe('getCurrentForMarket (M2, SEA expansion)', () => {
  const { NotFoundException } = jest.requireActual('@nestjs/common');
  const callWith = (getCurrent: jest.Mock, market?: string) =>
    (
      LegalDocumentService.prototype.getCurrentForMarket as (
        this: unknown,
        slug: string,
        market?: string,
      ) => Promise<unknown>
    ).call({ getCurrent }, 'privacy-policy', market);

  it('serves the market variant slug when one is authored', async () => {
    const getCurrent = jest
      .fn()
      .mockResolvedValue({ slug: 'privacy-policy-vn' });
    await expect(callWith(getCurrent, ' VN ')).resolves.toEqual({
      slug: 'privacy-policy-vn',
    });
    expect(getCurrent).toHaveBeenCalledWith(
      'privacy-policy-vn',
      expect.any(Date),
    );
  });

  it('falls back to the base document when the variant is absent', async () => {
    const getCurrent = jest
      .fn()
      .mockRejectedValueOnce(new NotFoundException('Legal document not found'))
      .mockResolvedValueOnce({ slug: 'privacy-policy' });
    await expect(callWith(getCurrent, 'VN')).resolves.toEqual({
      slug: 'privacy-policy',
    });
    expect(getCurrent).toHaveBeenNthCalledWith(
      1,
      'privacy-policy-vn',
      expect.any(Date),
    );
    expect(getCurrent).toHaveBeenNthCalledWith(
      2,
      'privacy-policy',
      expect.any(Date),
    );
  });

  it('skips variant lookup for absent or malformed market values', async () => {
    const getCurrent = jest.fn().mockResolvedValue({ slug: 'privacy-policy' });
    await callWith(getCurrent, undefined);
    await callWith(getCurrent, 'SEA'); // pseudo-region, not ISO-2
    await callWith(getCurrent, '../etc');
    expect(getCurrent).toHaveBeenCalledTimes(3);
    for (const call of getCurrent.mock.calls) {
      expect(call[0]).toBe('privacy-policy');
    }
  });

  it('propagates non-NotFound errors from the variant lookup', async () => {
    const boom = new Error('database down');
    const getCurrent = jest.fn().mockRejectedValue(boom);
    await expect(callWith(getCurrent, 'VN')).rejects.toBe(boom);
  });
});

describe('market-variant legal authoring (#1907)', () => {
  const VN_PRIVACY =
    '# Privacy Notice\n\n**Version:** 1.0\n\n# Thông báo quyền riêng tư\n\n**Phiên bản:** 1.0';
  const TH_PRIVACY =
    '# Privacy Notice\n\n**Version:** 3.1\n\n# ประกาศความเป็นส่วนตัว\n\n**เวอร์ชัน:** 3.1';
  const navigation = {
    profile: true,
    footer: true,
    labelEn: 'Privacy Notice',
    labelTh: 'ประกาศความเป็นส่วนตัว',
    order: 20,
  };
  const actor = { id: 'admin-1', label: 'Editor' };

  it('resolves the launch market from the slug suffix, launched markets only', () => {
    expect(legalMarketForSlug('privacy-policy-vn')).toBe('VN');
    // `about-us` is a base document, not a US variant — an unlaunched suffix
    // must never quietly claim its own singleton slot.
    expect(legalMarketForSlug('about-us')).toBeUndefined();
    expect(legalMarketForSlug('privacy-notice')).toBeUndefined();
  });

  it('accepts an English + Vietnamese document authored under a -vn slug', () => {
    expect(() =>
      assertLegalMarkdown(VN_PRIVACY, {
        slug: 'privacy-policy-vn',
        type: 'privacy_notice',
        version: '1.0',
      }),
    ).not.toThrow();
  });

  it('still demands a second locale: English alone fails under a -vn slug', () => {
    expect(() =>
      assertLegalMarkdown(
        '# Privacy Notice\n\n**Version:** 1.0\n\n**Phien ban:** 1.0',
        { slug: 'privacy-policy-vn', type: 'privacy_notice', version: '1.0' },
      ),
    ).toThrow(/English and Vietnamese/);
  });

  it('keeps the Thai pairing literal for base slugs', () => {
    expect(() =>
      assertLegalMarkdown(VN_PRIVACY, {
        slug: 'privacy-notice',
        type: 'privacy_notice',
        version: '1.0',
      }),
    ).toThrow(/English and Thai/);
  });

  it('holds the localized version anchor to the revision under review', () => {
    expect(() =>
      assertLegalMarkdown(
        VN_PRIVACY.replace('**Phiên bản:** 1.0', '**Phiên bản:** 0.9'),
        { slug: 'privacy-policy-vn', type: 'privacy_notice', version: '1.0' },
      ),
    ).toThrow(/version metadata/i);
  });

  it('rejects a -vn document missing its localized heading', () => {
    expect(() =>
      assertLegalMarkdown(
        VN_PRIVACY.replace('# Thông báo quyền riêng tư', 'Thông báo'),
        { slug: 'privacy-policy-vn', type: 'privacy_notice', version: '1.0' },
      ),
    ).toThrow(/headings are missing/i);
  });

  it('stamps the market on a variant definition and leaves the base unmarked', async () => {
    const session = {
      withTransaction: jest.fn(async (operation: () => Promise<void>) =>
        operation(),
      ),
      endSession: jest.fn().mockResolvedValue(undefined),
    };
    const documentModel = {
      create: jest.fn().mockResolvedValue([{ _id: new Types.ObjectId() }]),
    };
    const revisionModel = {
      create: jest.fn().mockResolvedValue([{ toObject: () => ({}) }]),
    };
    const service = new LegalDocumentService(
      documentModel as never,
      revisionModel as never,
      {} as never,
      {} as never,
      {} as never,
      { startSession: jest.fn().mockResolvedValue(session) } as never,
      { appendRequired: jest.fn().mockResolvedValue(undefined) } as never,
    );

    await service.createDocument(
      {
        slug: 'privacy-notice',
        type: 'privacy_notice',
        title: 'Privacy Notice',
        version: '3.1',
        effectiveAt: '2026-08-01T17:00:00.000Z',
        markdown: TH_PRIVACY,
        navigation,
      },
      actor,
    );
    await service.createDocument(
      {
        slug: 'privacy-policy-vn',
        type: 'privacy_notice',
        title: 'Privacy Notice (VN)',
        version: '1.0',
        effectiveAt: '2026-09-01T00:00:00.000Z',
        markdown: VN_PRIVACY,
        navigation,
      },
      actor,
    );

    const [base] = documentModel.create.mock.calls[0][0];
    const [variant] = documentModel.create.mock.calls[1][0];
    expect(base).toEqual(
      expect.objectContaining({
        slug: 'privacy-notice',
        singleton_key: 'privacy_notice',
      }),
    );
    expect(base.market).toBeUndefined();
    expect(variant).toEqual(
      expect.objectContaining({
        slug: 'privacy-policy-vn',
        singleton_key: 'privacy_notice',
        market: 'VN',
      }),
    );
  });

  it('refuses a variant for the default market: TH is the base document', async () => {
    const documentModel = { create: jest.fn() };
    const startSession = jest.fn();
    const service = new LegalDocumentService(
      documentModel as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { startSession } as never,
      {} as never,
    );

    // Before #1907 the legacy unique+sparse {singleton_key} index made a
    // second document of the same type impossible, which incidentally barred
    // `-th`. Widening that index removed the accident: a `-th` Privacy or
    // Terms document would now insert cleanly and shadow the base document
    // the acceptance flow validates against — a Thai member could accept one
    // document while the system checks another.
    await expect(
      service.createDocument(
        {
          slug: 'privacy-notice-th',
          type: 'privacy_notice',
          title: 'Privacy Notice (TH)',
          version: '3.1',
          effectiveAt: '2026-09-01T00:00:00.000Z',
          markdown: TH_PRIVACY,
          navigation,
        },
        actor,
      ),
    ).rejects.toThrow(/base document/i);
    expect(documentModel.create).not.toHaveBeenCalled();
    expect(startSession).not.toHaveBeenCalled();
  });

  it('resolves the Terms acceptance target from the base document only', async () => {
    const query = termsQuery({
      version: '2.2',
      content_sha256: 'a'.repeat(64),
      effective_at: new Date('2026-08-02T00:00:00.000Z'),
    });
    const findOne = jest.fn().mockReturnValue(query);
    const service = new LegalDocumentService(
      {} as never,
      { findOne } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await service.currentTermsTarget(new Date('2026-09-02T00:00:00.000Z'));

    const { slug } = findOne.mock.calls[0][0];
    expect(slug.$not.test('terms-of-service-vn')).toBe(true);
    expect(slug.$not.test('terms-of-service')).toBe(false);
    // The guard runs on most authenticated requests; it must not pull the
    // whole Terms markdown to read a version and a hash.
    expect(query.select).toHaveBeenCalledWith(
      'version content_sha256 effective_at',
    );
  });
});

describe('legal document content boundary', () => {
  it('canonicalizes line endings and Unicode before hashing', () => {
    const composed = canonicalizeLegalMarkdown('English\r\nภาษาไทย e\u0301');
    expect(composed).toBe('English\nภาษาไทย é');
    expect(legalContentSha256('English\r\nภาษาไทย e\u0301')).toBe(
      legalContentSha256('English\nภาษาไทย é'),
    );
  });

  it('accepts safe extensible slugs and rejects traversal or uppercase aliases', () => {
    expect(isSafeLegalSlug('terms-of-service')).toBe(true);
    expect(isSafeLegalSlug('merchant-program-2027')).toBe(true);
    expect(isSafeLegalSlug('../terms')).toBe(false);
    expect(isSafeLegalSlug('Terms')).toBe(false);
    expect(isSafeLegalSlug('a'.repeat(81))).toBe(false);
  });

  it('accepts bounded semantic versions and rejects unsafe route input', () => {
    expect(isSafeLegalVersion('2.2')).toBe(true);
    expect(isSafeLegalVersion('2.2.1')).toBe(true);
    expect(isSafeLegalVersion('../2.2')).toBe(false);
    expect(isSafeLegalVersion('1'.repeat(33))).toBe(false);
  });

  it('accepts exactly 150 KB and rejects the next byte', () => {
    const exact = `aก${'a'.repeat(150 * 1024 - 4)}`;
    expect(Buffer.byteLength(assertLegalMarkdown(exact), 'utf8')).toBe(
      150 * 1024,
    );
    expect(() => assertLegalMarkdown(`${exact}a`)).toThrow(/150 KB/);
  });

  it('applies the cap to UTF-8 bytes, not JavaScript character count', () => {
    expect(() => assertLegalMarkdown('ก'.repeat(60 * 1024))).toThrow(/150 KB/);
  });

  it.each([
    ['missing Thai', '# Terms\n\nEnglish only'],
    ['missing English', '# ข้อกำหนด\n\nภาษาไทยเท่านั้น'],
    ['raw HTML', '# Terms ข้อกำหนด\n\n<script>alert(1)</script>'],
    ['unsafe link', '# Terms ข้อกำหนด\n\n[open](javascript:alert(1))'],
    [
      'control in link',
      '# Terms ข้อกำหนด\n\n[open](https://example.com/\u0001)',
    ],
  ])('rejects %s at the approved Markdown boundary', (_case, markdown) => {
    expect(() => assertLegalMarkdown(markdown)).toThrow();
  });

  it('allows only bounded HTTPS and mailto Markdown links', () => {
    expect(() =>
      assertLegalMarkdown(
        '# Terms ข้อกำหนด\n\n[Site](https://gogocash.co/legal) [Email](mailto:dpo@gogocash.co)',
      ),
    ).not.toThrow();
  });

  it.each([
    ['H4 heading', '#### Hidden'],
    ['blockquote', '> quoted'],
    ['fenced code', '```js\ncode\n```'],
    ['image', '![alt](https://gogocash.co/image.png)'],
    ['reference link', '[label][ref]'],
    ['strikethrough', '~~deleted~~'],
    ['task list', '- [x] done'],
  ])('rejects unsupported %s constructs', (_case, construct) => {
    expect(() =>
      assertLegalMarkdown(`# Terms ข้อกำหนด\n\n${construct}`),
    ).toThrow(/unsupported/i);
  });

  it('enforces canonical headings and exact bilingual version metadata', () => {
    const valid =
      '# Terms of Service\n\n**Version:** 2.2\n\n# เงื่อนไขการใช้งาน\n\n**เวอร์ชัน:** 2.2';
    expect(() =>
      assertLegalMarkdown(valid, {
        type: 'terms_of_service',
        version: '2.2',
      }),
    ).not.toThrow();
    expect(() =>
      assertLegalMarkdown(
        valid.replace('**เวอร์ชัน:** 2.2', '**เวอร์ชัน:** 2.1'),
        {
          type: 'terms_of_service',
          version: '2.2',
        },
      ),
    ).toThrow(/version metadata/i);
  });

  it('grandfathers only hashless 2.2 evidence and requires every newer hash', () => {
    expect(
      evaluateTermsAcceptance(
        { version: '2.2', contentSha256: 'a'.repeat(64) },
        { version: '2.2' },
      ),
    ).toEqual({ required: false, grandfathered: true });
    expect(
      evaluateTermsAcceptance(
        { version: '2.3', contentSha256: 'b'.repeat(64) },
        { version: '2.3' },
      ),
    ).toEqual({ required: true, grandfathered: false });
  });

  it('accepts exact registration evidence and only grandfathers fully missing baseline 2.2 evidence', () => {
    const current22 = { version: '2.2', contentSha256: 'a'.repeat(64) };
    expect(registrationAcceptanceDecision(current22, {})).toEqual({
      accepted: true,
      legacyBaseline: true,
    });
    expect(
      registrationAcceptanceDecision(current22, {
        terms_version: '2.2',
        terms_content_sha256: 'a'.repeat(64),
      }),
    ).toEqual({ accepted: true, legacyBaseline: false });
    expect(
      registrationAcceptanceDecision(current22, { terms_version: '2.2' }),
    ).toEqual({ accepted: false, legacyBaseline: false });
    expect(
      registrationAcceptanceDecision(
        { version: '2.3', contentSha256: 'b'.repeat(64) },
        {},
      ),
    ).toEqual({ accepted: false, legacyBaseline: false });
  });

  it('returns 428 with the current target for stale registration evidence', async () => {
    const service = new LegalDocumentService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    jest.spyOn(service, 'currentTermsTarget').mockResolvedValue({
      version: '2.3',
      contentSha256: 'b'.repeat(64),
      effectiveAt: '2026-09-01T00:00:00.000Z',
    });

    await expect(
      service.registrationTermsAcceptance({
        terms_version: '2.2',
        terms_content_sha256: 'a'.repeat(64),
      }),
    ).rejects.toMatchObject({ status: 428 });
  });

  it('reports legal availability readiness from the persisted revisions', async () => {
    const lean = jest.fn().mockResolvedValue([
      {
        type: 'terms_of_service',
        version: '2.2',
        publication_status: 'draft',
        effective_at: new Date('2026-08-01T17:00:00.000Z'),
        content_sha256: TERMS_2_2_CONTENT_SHA256,
      },
      {
        type: 'privacy_notice',
        version: '3.1',
        publication_status: 'published',
        effective_at: new Date('2026-08-01T17:00:00.000Z'),
        content_sha256: PRIVACY_3_1_CONTENT_SHA256,
      },
    ]);
    const revisionModel = { find: jest.fn().mockReturnValue({ lean }) };
    const service = new LegalDocumentService(
      {} as never,
      revisionModel as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await expect(
      service.availabilityReadiness(new Date('2026-08-02T00:00:00.000Z')),
    ).resolves.toEqual({
      ready: false,
      terms_effective: false,
      privacy_present: true,
      blockers: [LEGAL_TERMS_NOT_PUBLISHED],
    });
    expect(revisionModel.find).toHaveBeenCalledWith(
      { type: { $in: ['terms_of_service', 'privacy_notice'] } },
      {
        _id: 0,
        // `slug` is what separates a base document from a market variant
        // (#1907). Drop it from the projection and every row reads as a base
        // document again — readiness fails OPEN, which is the one direction
        // this gate must never fail.
        slug: 1,
        type: 1,
        version: 1,
        publication_status: 1,
        effective_at: 1,
        content_sha256: 1,
      },
    );
  });

  it('keeps readiness on the base documents when a market variant is published', async () => {
    const lean = jest.fn().mockResolvedValue([
      {
        slug: 'terms-of-service',
        type: 'terms_of_service',
        version: '2.2',
        publication_status: 'draft',
        effective_at: new Date('2026-08-01T17:00:00.000Z'),
        content_sha256: TERMS_2_2_CONTENT_SHA256,
      },
      {
        slug: 'terms-of-service-vn',
        type: 'terms_of_service',
        version: '1.0',
        publication_status: 'published',
        effective_at: new Date('2026-08-01T17:00:00.000Z'),
        content_sha256: 'f'.repeat(64),
      },
      {
        slug: 'privacy-notice',
        type: 'privacy_notice',
        version: '3.1',
        publication_status: 'published',
        effective_at: new Date('2026-08-01T17:00:00.000Z'),
        content_sha256: PRIVACY_3_1_CONTENT_SHA256,
      },
    ]);
    const service = new LegalDocumentService(
      {} as never,
      { find: jest.fn().mockReturnValue({ lean }) } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    // currentTermsTarget() resolves against base slugs only and would 503
    // here, so a green gate would promote a deploy with no acceptable Terms.
    await expect(
      service.availabilityReadiness(new Date('2026-08-02T00:00:00.000Z')),
    ).resolves.toMatchObject({
      ready: false,
      terms_effective: false,
      blockers: [LEGAL_TERMS_NOT_PUBLISHED],
    });
  });

  it('emits null hash and acceptedAt for a hashless grandfathered 2.2 record', async () => {
    const revisionModel = {
      findOne: jest.fn().mockReturnValue(
        termsQuery({
          version: '2.2',
          content_sha256: 'a'.repeat(64),
          effective_at: new Date('2026-08-02T00:00:00.000Z'),
        }),
      ),
    };
    const findTermsAcceptanceById = jest.fn().mockResolvedValue({
      terms_version_accepted: '2.2',
      age_attested_at: new Date('2026-07-01T00:00:00.000Z'),
    });
    const service = new LegalDocumentService(
      {} as never,
      revisionModel as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { findTermsAcceptanceById } as unknown as UserReadPort,
    );

    await expect(
      service.acceptanceStatus('507f1f77bcf86cd799439011'),
    ).resolves.toEqual({
      required: false,
      grandfathered: true,
      current: {
        version: '2.2',
        contentSha256: 'a'.repeat(64),
        effectiveAt: '2026-08-02T00:00:00.000Z',
      },
      accepted: {
        version: '2.2',
        contentSha256: null,
        acceptedAt: null,
      },
    });
    expect(findTermsAcceptanceById).toHaveBeenCalledWith(
      '507f1f77bcf86cd799439011',
    );
  });
});

describe('admin legal documents name their country (#4370)', () => {
  const actor = { id: 'admin-1', label: 'Super Admin' };

  /**
   * The find().sort().lean() chain getAdminDocuments reads both lists with,
   * shaped like a Mongoose query: each step returns the query, and awaiting
   * it answers the rows. Steps the read does not take are recorded too, so a
   * projection, a cap or an offset shows in the calls instead of passing.
   */
  function sortedRows(rows: unknown[]) {
    const query = {
      select: jest.fn().mockReturnThis(),
      sort: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      maxTimeMS: jest.fn().mockReturnThis(),
      lean: jest.fn().mockReturnThis(),
      then: (
        onFulfilled?: (value: unknown[]) => unknown,
        onRejected?: (reason: unknown) => unknown,
      ) => Promise.resolve(rows).then(onFulfilled, onRejected),
    };
    return { find: jest.fn().mockReturnValue(query), query };
  }

  function listService(documents: unknown[]) {
    const documentModel = sortedRows(documents);
    const revisionModel = sortedRows([]);
    const service = new LegalDocumentService(
      documentModel as never,
      revisionModel as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    return { service, documentModel, revisionModel };
  }

  it('given two base documents and a Vietnam variant > then every document names its country, null (All countries) for a base document', async () => {
    const cookieId = new Types.ObjectId();
    // Lean rows as stored: createDocument and the baseline seed leave
    // `market` off a base document and stamp it on a variant.
    const { service } = listService([
      {
        _id: cookieId,
        slug: 'cookie-notice',
        type: 'general',
        revision: 1,
        archived_at: null,
        updatedAt: new Date('2026-08-02T00:00:00.000Z'),
      },
      {
        _id: new Types.ObjectId(),
        slug: 'privacy-notice',
        type: 'privacy_notice',
        singleton_key: 'privacy_notice',
        revision: 3,
        archived_at: null,
      },
      {
        _id: new Types.ObjectId(),
        slug: 'privacy-policy-vn',
        type: 'privacy_notice',
        singleton_key: 'privacy_notice',
        market: 'VN',
        revision: 0,
        archived_at: null,
      },
    ]);

    const { documents } = await service.getAdminDocuments();

    expect(documents.map((row) => [row.slug, row.market])).toEqual([
      ['cookie-notice', null],
      ['privacy-notice', null],
      ['privacy-policy-vn', 'VN'],
    ]);
    // The whole row, so the definition gains `market` and nothing else.
    expect(documents[0]).toEqual({
      id: String(cookieId),
      slug: 'cookie-notice',
      type: 'general',
      revision: 1,
      archivedAt: null,
      updatedAt: '2026-08-02T00:00:00.000Z',
      market: null,
    });
  });

  it('given a stored market in lower case, a null one, a three-letter one and none under a -vn slug > then the market is the stored code upper-cased or null, never the stored text or the slug', async () => {
    const { service, documentModel, revisionModel } = listService([
      {
        _id: new Types.ObjectId(),
        slug: 'terms-of-service-ph',
        type: 'terms_of_service',
        singleton_key: 'terms_of_service',
        market: 'ph',
        revision: 0,
        archived_at: null,
      },
      {
        _id: new Types.ObjectId(),
        slug: 'terms-of-service',
        type: 'terms_of_service',
        singleton_key: 'terms_of_service',
        market: null,
        revision: 2,
        archived_at: null,
      },
      // A stored value that is not a two-letter code reads null, never the
      // stored text, even under a launch-market slug.
      {
        _id: new Types.ObjectId(),
        slug: 'cookie-notice-la',
        type: 'general',
        market: 'LAO',
        revision: 0,
        archived_at: null,
      },
      // Made before #1919, so no market is stored. The `-vn` slug must not
      // stand in for one: the Markets readiness counts the stored field.
      {
        _id: new Types.ObjectId(),
        slug: 'cookie-notice-vn',
        type: 'general',
        revision: 1,
        archived_at: null,
      },
    ]);

    const { documents } = await service.getAdminDocuments();

    expect(documents.map((row) => row.market)).toEqual([
      'PH',
      null,
      null,
      null,
    ]);
    // Both lists are whole reads that keep every stored field. The fake
    // answers the same rows whatever the options, so a projection that drops
    // `market`, a cap or an offset passes the rows above and fails here.
    for (const { find, query } of [documentModel, revisionModel]) {
      expect(find.mock.calls).toEqual([[]]);
      expect(query.select).not.toHaveBeenCalled();
      expect(query.lean).toHaveBeenCalledTimes(1);
      expect(query.limit).not.toHaveBeenCalled();
      expect(query.skip).not.toHaveBeenCalled();
    }
    expect(documentModel.query.sort.mock.calls).toEqual([[{ slug: 1 }]]);
    expect(revisionModel.query.sort.mock.calls).toEqual([
      [{ slug: 1, createdAt: -1 }],
    ]);
    // `toEqual` ignores key order, and MongoDB sorts by the first key first.
    expect(Object.keys(revisionModel.query.sort.mock.calls[0][0])).toEqual([
      'slug',
      'createdAt',
    ]);
  });

  it('given a Philippines variant is archived > then the archive answer names its market too', async () => {
    const session = {
      withTransaction: jest.fn(async (operation: () => Promise<void>) =>
        operation(),
      ),
      endSession: jest.fn().mockResolvedValue(undefined),
    };
    const archived = {
      _id: new Types.ObjectId(),
      slug: 'cookie-notice-ph',
      type: 'general',
      market: 'PH',
      revision: 2,
      archived_at: new Date('2026-10-30T00:00:00.000Z'),
      archived_by: actor.id,
    };
    const documentModel = {
      findOneAndUpdate: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue(archived),
      }),
    };
    const service = new LegalDocumentService(
      documentModel as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { startSession: jest.fn().mockResolvedValue(session) } as never,
      { appendRequired: jest.fn().mockResolvedValue(undefined) } as never,
    );

    await expect(
      service.archiveDocument(
        'cookie-notice-ph',
        { expectedRevision: 1, reason: 'Replaced by the base notice' },
        actor,
      ),
    ).resolves.toMatchObject({
      slug: 'cookie-notice-ph',
      archivedAt: '2026-10-30T00:00:00.000Z',
      market: 'PH',
    });
  });
});
