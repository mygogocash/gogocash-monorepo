import { createHash } from 'crypto';
import { hashOtp, verifyOtpHash } from './otp-hash';

describe('otp-hash', () => {
  it('round-trips a code', async () => {
    const stored = await hashOtp('123456');
    await expect(verifyOtpHash('123456', stored)).resolves.toBe(true);
  });

  it('rejects a wrong code', async () => {
    const stored = await hashOtp('123456');
    await expect(verifyOtpHash('654321', stored)).resolves.toBe(false);
  });

  it('produces a salted hash, never a stable digest', async () => {
    const a = await hashOtp('123456');
    const b = await hashOtp('123456');
    expect(a).not.toBe(b);
    expect(a.startsWith('$2')).toBe(true);
  });

  it('rejects a legacy SHA-256 digest without throwing', async () => {
    const legacy = createHash('sha256').update('123456').digest('hex');
    await expect(verifyOtpHash('123456', legacy)).resolves.toBe(false);
  });

  it.each(['verified', 'consumed', ''])(
    'rejects the %j sentinel without throwing',
    async (sentinel) => {
      await expect(verifyOtpHash('123456', sentinel)).resolves.toBe(false);
    },
  );
});
