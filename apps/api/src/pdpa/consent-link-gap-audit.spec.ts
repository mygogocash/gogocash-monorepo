import {
  maskConsentAuditId,
  splitUnlinkedEarners,
} from '../../scripts/audit-consent-link-gap';

/**
 * #1944. The leftover split is the close criterion — imported buyers stay
 * fail-closed; only app residue is a real heal target.
 */

describe('splitUnlinkedEarners', () => {
  it('counts MyCashback-linked leftovers as the import floor', () => {
    expect(
      splitUnlinkedEarners([
        { hasMycashbackLink: true },
        { hasMycashbackLink: true },
        { hasMycashbackLink: false },
      ]),
    ).toEqual({ imported_buyer_floor: 2, app_session_residue: 1 });
  });

  it('treats an empty leftover as no gap on either side', () => {
    expect(splitUnlinkedEarners([])).toEqual({
      imported_buyer_floor: 0,
      app_session_residue: 0,
    });
  });
});

describe('maskConsentAuditId', () => {
  it('keeps only the last six characters', () => {
    expect(maskConsentAuditId('68bf99fed9667685c1637607')).toBe('...637607');
  });
});
