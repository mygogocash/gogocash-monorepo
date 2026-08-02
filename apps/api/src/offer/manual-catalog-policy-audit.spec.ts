import {
  buildInvalidManualCatalogPolicyExpression,
  buildValidManualCatalogPolicyExpression,
} from './manual-catalog-policy-audit';

describe('manual catalogue policy audit expression', () => {
  it('pins a live receipt to the expected manual offer and validates every bounded numeric field', () => {
    const serialized = JSON.stringify(
      buildValidManualCatalogPolicyExpression({
        expectedCatalogOfferId: 116955730846111,
      }),
    );

    expect(serialized).toContain('116955730846111');
    expect(serialized).toContain('catalog_max_cap');
    expect(serialized).toContain(String(Number.MAX_VALUE));
    expect(serialized).toContain('catalog_policy_version');
    expect(serialized).toContain(String(Number.MAX_SAFE_INTEGER));
    expect(serialized).toContain('^[A-Z]{3,8}$');
  });

  it('requires conversion currency equality for stored money rows', () => {
    expect(
      JSON.stringify(
        buildValidManualCatalogPolicyExpression({
          compareConversionCurrency: true,
        }),
      ),
    ).toContain('$toUpper');
  });

  it('builds the invalid predicate as the exact negation of validity', () => {
    const valid = buildValidManualCatalogPolicyExpression();
    expect(buildInvalidManualCatalogPolicyExpression()).toEqual({
      $not: [valid],
    });
  });
});
