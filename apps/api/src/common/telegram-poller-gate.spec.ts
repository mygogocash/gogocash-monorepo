import { isTelegramPollerEnabled } from './telegram-poller-gate';

describe('isTelegramPollerEnabled', () => {
  it('given no token > then the poller stays off regardless of the flag', () => {
    expect(isTelegramPollerEnabled({})).toBe(false);
    expect(isTelegramPollerEnabled({ TELEGRAM_POLLER_ENABLED: 'true' })).toBe(
      false,
    );
    expect(
      isTelegramPollerEnabled({
        TELEGRAM_BOT_TOKEN: '',
        TELEGRAM_POLLER_ENABLED: 'true',
      }),
    ).toBe(false);
  });

  it('given the PLACEHOLDER sentinel (even padded) > then the poller stays off', () => {
    expect(isTelegramPollerEnabled({ TELEGRAM_BOT_TOKEN: 'PLACEHOLDER' })).toBe(
      false,
    );
    // Trimmed like auth.service normalizeTelegramBotToken: a padded sentinel
    // or whitespace-only token is not a real token.
    expect(
      isTelegramPollerEnabled({ TELEGRAM_BOT_TOKEN: ' PLACEHOLDER ' }),
    ).toBe(false);
    expect(isTelegramPollerEnabled({ TELEGRAM_BOT_TOKEN: '   ' })).toBe(false);
  });

  it('given a real token and no flag > then the poller runs (pre-split behavior preserved)', () => {
    expect(
      isTelegramPollerEnabled({ TELEGRAM_BOT_TOKEN: '12345:real-token' }),
    ).toBe(true);
  });

  it('given a real token and only the literal false > then the poller is off', () => {
    expect(
      isTelegramPollerEnabled({
        TELEGRAM_BOT_TOKEN: '12345:real-token',
        TELEGRAM_POLLER_ENABLED: 'false',
      }),
    ).toBe(false);
    // Same exact-match idiom as CRON_ENABLED: anything else leaves it running.
    for (const raw of ['FALSE', '0', 'true', ' false ']) {
      expect(
        isTelegramPollerEnabled({
          TELEGRAM_BOT_TOKEN: '12345:real-token',
          TELEGRAM_POLLER_ENABLED: raw,
        }),
      ).toBe(true);
    }
  });

  it('never reads ambient process.env when handed an env object', () => {
    const prior = process.env.TELEGRAM_BOT_TOKEN;
    process.env.TELEGRAM_BOT_TOKEN = '99999:ambient-token';
    try {
      // An injected env that omits the token must report off — no fallback.
      expect(isTelegramPollerEnabled({})).toBe(false);
    } finally {
      if (prior === undefined) delete process.env.TELEGRAM_BOT_TOKEN;
      else process.env.TELEGRAM_BOT_TOKEN = prior;
    }
  });
});
