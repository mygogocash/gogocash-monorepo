import { stripCredentialFields } from './strip-credential-fields';

describe('stripCredentialFields', () => {
  it('removes token/secret/key/signature case-insensitively and keeps audit fields', () => {
    expect(
      stripCredentialFields({
        conversionId: 'OPT-1',
        token: 'live-secret',
        Token: 'also-secret',
        secret: 'x',
        KEY: 'y',
        Signature: 'z',
        commission: '5',
      }),
    ).toEqual({
      conversionId: 'OPT-1',
      commission: '5',
    });
  });

  it('returns an empty object unchanged', () => {
    expect(stripCredentialFields({})).toEqual({});
  });
});
