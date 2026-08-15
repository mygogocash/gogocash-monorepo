import { productAuthorityFor, reasonFor } from './mintability';

describe('reasonFor', () => {
  it('reports ok for a live managed offer', () => {
    expect(reasonFor({ source: 'involve', status: 'approved' }, true)).toBe(
      'ok',
    );
  });

  // 74 production rows have no `status`. $nin matches documents where the field
  // is absent, so Mongo treats these as live — the mapping must agree or the
  // badge contradicts the authoritative boolean across a large slice of the
  // catalogue.
  it('treats a missing status as ok, not pending_review', () => {
    expect(reasonFor({ source: 'involve' }, true)).toBe('ok');
  });

  it('names a source with no registered provider', () => {
    expect(reasonFor({ source: 'manual', status: 'approved' }, false)).toBe(
      'no_provider_for_source',
    );
  });

  // Lazada's exact shape: approved, enabled, partner-available, and permanently
  // unmintable. Every curation flag is healthy, so nothing but the provider
  // registry can explain the failure.
  it('names the pasted-link case even when every curation flag is healthy', () => {
    expect(
      reasonFor(
        {
          source: 'manual',
          status: 'approved',
          disabled: false,
          partner_availability: 'available',
        },
        false,
      ),
    ).toBe('no_provider_for_source');
  });

  it('reports disabled', () => {
    expect(reasonFor({ source: 'involve', disabled: true }, true)).toBe(
      'disabled',
    );
  });

  it('reports pending_review', () => {
    expect(
      reasonFor({ source: 'involve', status: 'pending_review' }, true),
    ).toBe('pending_review');
  });

  it('reports rejected', () => {
    expect(reasonFor({ source: 'involve', status: 'rejected' }, true)).toBe(
      'rejected',
    );
  });

  it('reports partner_unavailable', () => {
    expect(
      reasonFor(
        { source: 'involve', partner_availability: 'unavailable' },
        true,
      ),
    ).toBe('partner_unavailable');
  });

  // Precedence: no_provider_for_source is the only cause whose remedy is not
  // "flip a flag on this row", so it must win over every flag-based reason.
  it('ranks no_provider_for_source above disabled when both apply', () => {
    expect(reasonFor({ source: 'manual', disabled: true }, false)).toBe(
      'no_provider_for_source',
    );
  });

  it('ranks disabled above partner_unavailable when both apply', () => {
    expect(
      reasonFor(
        {
          source: 'involve',
          disabled: true,
          partner_availability: 'unavailable',
        },
        true,
      ),
    ).toBe('disabled');
  });

  it('does not throw on a missing source', () => {
    expect(reasonFor({}, false)).toBe('no_provider_for_source');
  });
});

/*
 * #1835 — `merchant_domains` is absent on all 262 production offers, so every
 * active offer authorizes product URLs against its partner-supplied
 * `preview_url` alone. That is not a rare degraded path; it is the whole
 * catalogue, and it is silent: the offer looks configured to the operator while
 * a member on a different regional host gets a Shop Now button that never works.
 *
 * The write path already exists end to end. What did not exist was any way to
 * SEE which offers need it — the field appears only inside one offer's edit
 * form, one at a time, across 187 rows.
 *
 * `productAuthorityFor` is derived from `reviewedMerchantAuthorities`, the same
 * function the mint calls, so the badge cannot claim an offer is configured
 * while the mint rejects its URLs. A separate re-implementation here would
 * reproduce exactly the class of drift the ticket describes.
 */
describe('productAuthorityFor', () => {
  it('reports a reviewed authority when domains are configured', () => {
    expect(
      productAuthorityFor({
        merchant_domains: ['shopee.co.th'],
        preview_url: 'https://partner.example/track?id=1',
        source: 'involve',
      }),
    ).toBe('reviewed');
  });

  it('reports the fallback when the field is absent — the state of all 262 rows', () => {
    expect(
      productAuthorityFor({
        preview_url: 'https://partner.example/track?id=1',
        source: 'involve',
      }),
    ).toBe('preview_url_fallback');
  });

  it('reports the fallback when every configured entry is unusable', () => {
    // The silent drop from #1516: entries failing the character class vanish,
    // so an offer listing several hosts can behave as if it lists none.
    expect(
      productAuthorityFor({
        merchant_domains: ['not a host', 'http://x.example'],
        preview_url: 'https://partner.example/track?id=1',
        source: 'involve',
      }),
    ).toBe('preview_url_fallback');
  });

  it('reports the fallback for a scalar written by something outside this app', () => {
    expect(
      productAuthorityFor({
        merchant_domains: 'shopee.co.th' as unknown as string[],
        preview_url: 'https://partner.example/track?id=1',
        source: 'involve',
      }),
    ).toBe('preview_url_fallback');
  });

  it('reports the fallback for accesstrade, which authorizes nothing at all', () => {
    /*
     * Accesstrade `preview_url` historically held the run_tracking endpoint
     * rather than the advertiser, so the mint refuses to trust it as an
     * authority. Such an offer authorizes NO host — strictly worse than the
     * fallback, and it must not read as configured.
     */
    expect(
      productAuthorityFor({
        preview_url: 'https://run.accesstrade.example/x',
        source: 'accesstrade',
      }),
    ).toBe('preview_url_fallback');
  });
});
