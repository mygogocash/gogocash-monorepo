import { REFERRAL_VISIT_DEVICES, referralVisitDevice } from './referral-device';

describe('referralVisitDevice', () => {
  it('given an iPhone Safari agent > then reports iphone', () => {
    expect(
      referralVisitDevice(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
      ),
    ).toBe('iphone');
  });

  it('given an iPad agent > then reports ipad rather than iphone', () => {
    expect(
      referralVisitDevice(
        'Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
      ),
    ).toBe('ipad');
  });

  it('given the Samsung Internet browser > then reports samsung', () => {
    expect(
      referralVisitDevice(
        'Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/25.0 Chrome/121.0.0.0 Mobile Safari/537.36',
      ),
    ).toBe('samsung');
  });

  it('given a Samsung handset running plain Chrome > then still reports samsung', () => {
    expect(
      referralVisitDevice(
        'Mozilla/5.0 (Linux; Android 14; SM-A546E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Mobile Safari/537.36',
      ),
    ).toBe('samsung');
  });

  it('given a non-Samsung Android handset > then reports android', () => {
    expect(
      referralVisitDevice(
        'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Mobile Safari/537.36',
      ),
    ).toBe('android');
  });

  it('given a desktop Mac > then reports mac', () => {
    expect(
      referralVisitDevice(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36',
      ),
    ).toBe('mac');
  });

  it('given a desktop Windows machine > then reports windows', () => {
    expect(
      referralVisitDevice(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36',
      ),
    ).toBe('windows');
  });

  it('given the LINE in-app browser on iOS > then still reports iphone', () => {
    expect(
      referralVisitDevice(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Line/14.5.0',
      ),
    ).toBe('iphone');
  });

  it('given nothing at all > then reports unknown rather than guessing', () => {
    expect(referralVisitDevice(undefined)).toBe('unknown');
    expect(referralVisitDevice('')).toBe('unknown');
    expect(referralVisitDevice('   ')).toBe('unknown');
  });

  it('given an unrecognised agent > then reports other', () => {
    expect(referralVisitDevice('curl/8.4.0')).toBe('other');
  });

  /*
   * The bucket is the WHOLE point: a raw agent string is a fingerprint, and
   * keeping one would undo the deletion this system promises. Every answer must
   * therefore come from the fixed list, no matter what arrives.
   */
  it('given a hostile agent string > then never returns anything off the list', () => {
    const hostile = `${'A'.repeat(5000)} iPhone Android Windows`;
    expect(REFERRAL_VISIT_DEVICES).toContain(referralVisitDevice(hostile));
  });
});
