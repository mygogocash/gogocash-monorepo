import { reasonFor } from './mintability';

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
