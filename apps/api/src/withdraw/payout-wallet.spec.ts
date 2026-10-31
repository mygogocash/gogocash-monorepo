import { provenPayoutWallet } from './payout-wallet';

const WALLET = `0x${'ab'.repeat(20)}`;
const MIXED = `0x${'AB'.repeat(20)}`;
const OTHER = `0x${'cd'.repeat(20)}`;

describe('provenPayoutWallet (#4655)', () => {
  it('returns the lowercase wallet when the stored address is the MiniPay sign-in wallet, in any letter case', () => {
    expect(
      provenPayoutWallet({ id_firebase: `minipay:${WALLET}`, address: WALLET }),
    ).toBe(WALLET);
    expect(
      provenPayoutWallet({ id_firebase: `minipay:${WALLET}`, address: MIXED }),
    ).toBe(WALLET);
    expect(
      provenPayoutWallet({ id_firebase: `minipay:${MIXED}`, address: WALLET }),
    ).toBe(WALLET);
  });

  it('returns null when the stored address names another wallet', () => {
    expect(
      provenPayoutWallet({ id_firebase: `minipay:${WALLET}`, address: OTHER }),
    ).toBeNull();
  });

  it('returns null for an account that does not sign in with a MiniPay wallet', () => {
    for (const id_firebase of [
      'firebase-uid-1',
      `line_${WALLET}`,
      'telegram_42',
      `email_${WALLET}`,
      `deleted:${WALLET}`,
      '',
    ]) {
      expect(provenPayoutWallet({ id_firebase, address: WALLET })).toBeNull();
    }
  });

  it('returns null for a malformed sign-in id or address, and for missing fields', () => {
    for (const id_firebase of [
      'minipay:',
      'minipay:0x1234',
      `xminipay:${WALLET}`,
      `deleted:minipay:${WALLET}`,
      `minipay: ${WALLET}`,
      `minipay:${WALLET} `,
      `minipay:${WALLET}ab`,
      `MINIPAY:${WALLET}`,
      `minipay:0X${'ab'.repeat(20)}`,
    ]) {
      expect(provenPayoutWallet({ id_firebase, address: WALLET })).toBeNull();
    }
    for (const address of [
      '',
      ` ${WALLET}`,
      `${WALLET} `,
      `0X${'ab'.repeat(20)}`,
      '0x1234',
    ]) {
      expect(
        provenPayoutWallet({ id_firebase: `minipay:${WALLET}`, address }),
      ).toBeNull();
    }
    expect(provenPayoutWallet({ id_firebase: `minipay:${WALLET}` })).toBeNull();
    expect(provenPayoutWallet({ address: WALLET })).toBeNull();
    expect(provenPayoutWallet({ id_firebase: 42, address: WALLET })).toBeNull();
    expect(provenPayoutWallet(null)).toBeNull();
    expect(provenPayoutWallet(undefined)).toBeNull();
  });
});
