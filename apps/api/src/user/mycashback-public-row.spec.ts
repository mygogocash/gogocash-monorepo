import { toPublicMyCashbackRow } from './mycashback-public-row';

describe('toPublicMyCashbackRow', () => {
  it('given a buyer token and withdrawal password > then it returns neither and previews the last four', () => {
    const out = toPublicMyCashbackRow({
      _id: 'mcb-1',
      buyerToken: ' bt_partner_1234 ',
      withdrawalPassword: '$2b$hash',
      email: 'a@example.com',
    });

    expect(out).toEqual({
      _id: 'mcb-1',
      email: 'a@example.com',
      buyerTokenPreview: '…1234',
    });
  });

  it('given an undeclared legacy credential field > then it is dropped too', () => {
    const out = toPublicMyCashbackRow({
      _id: 'mcb-1',
      tngdAccessToken: 'secret',
      refresh_token: 'secret',
      apiSecret: 'secret',
      flags: { hasRequestTNGDToken: true },
    });

    expect(out).toEqual({ _id: 'mcb-1', flags: { hasRequestTNGDToken: true } });
  });

  it('given a very short token > then it shows no characters of it', () => {
    expect(toPublicMyCashbackRow({ buyerToken: 'abcd' })).toEqual({
      buyerTokenPreview: '…',
    });
  });

  it('given an already-sanitised row > then the preview survives a second pass', () => {
    const once = toPublicMyCashbackRow({ buyerToken: 'bt_partner_1234' });
    expect(toPublicMyCashbackRow(once)).toEqual({ buyerTokenPreview: '…1234' });
  });

  it('given no token > then it adds no preview', () => {
    expect(toPublicMyCashbackRow({ _id: 'x', buyerToken: '' })).toEqual({
      _id: 'x',
    });
  });
});
