import { Logger } from '@nestjs/common';
import { TelegramBotService } from './telegram-bot.service';
import { MongoTelegramMemberAdapter } from './telegram-member.mongo.adapter';

type SentMessage = [number, string, Record<string, any>];

/**
 * Telegram offers two kinds of inline button:
 *   - `web_app` → opens inside Telegram's own Mini App webview
 *   - `url`     → hands the link to the device's browser
 *
 * GoGoCash links must use `url`. The in-app webview is an isolated container:
 * storage written there does not reach the real browser, so a referral captured
 * from a link would be stranded, and sign-in/payments are less reliable there.
 */
function makeService() {
  const sent: SentMessage[] = [];
  const bot = {
    telegram: {
      sendMessage: jest.fn(async (...args: SentMessage) => {
        sent.push(args);
        return {};
      }),
    },
  };

  const service = new TelegramBotService(
    bot as never,
    new MongoTelegramMemberAdapter({} as never),
    {} as never,
    {} as never,
  );

  return { service, sent };
}

function firstButton(sent: SentMessage[]) {
  const [, , extra] = sent[0];
  return extra.reply_markup.inline_keyboard[0][0] as Record<string, unknown>;
}

describe('TelegramBotService link buttons', () => {
  it('openWebApp > given a target url > then sends a browser url button, not a Mini App button', async () => {
    const { service, sent } = makeService();

    await service.openWebApp(123, 'https://app.gogocash.co');

    const button = firstButton(sent);
    expect(button).not.toHaveProperty('web_app');
    expect(button.url).toBe('https://app.gogocash.co');
  });

  it('sendLoginToken > given a login token > then the button opens the browser', async () => {
    const { service, sent } = makeService();

    await service.sendLoginToken(123, 'tok-1', 'email', 'a@b.co');

    const button = firstButton(sent);
    expect(button).not.toHaveProperty('web_app');
    expect(String(button.url)).toContain('/auth/callback?token=tok-1');
  });

  it('sendRegistrationSuccess > given a registration message > then the button opens the browser', async () => {
    const { service, sent } = makeService();

    await service.sendRegistrationSuccess(123, 'tok-2', 'a@b.co');

    const button = firstButton(sent);
    expect(button).not.toHaveProperty('web_app');
    expect(String(button.url)).toContain('/auth/callback?token=tok-2');
  });

  it('every outbound button > then none of them use the Mini App container', async () => {
    const { service, sent } = makeService();

    await service.openWebApp(1, 'https://app.gogocash.co');
    await service.sendLoginToken(1, 't', 'mobile', '0812345678');
    await service.sendRegistrationSuccess(1, 't', undefined, '0812345678');

    expect(JSON.stringify(sent)).not.toContain('web_app');
  });
});

describe('TelegramBotService.updateLoginSession', () => {
  function makeWithCache(stored: Record<string, unknown> | undefined) {
    // cache-manager resolves get/set asynchronously. A missing await on
    // `get` made the session guard a Promise (always truthy), so an expired
    // or never-created session was resurrected as `{ ...updates }`.
    const cache = {
      get: jest.fn(async () => stored),
      set: jest.fn(async () => undefined),
      del: jest.fn(async () => undefined),
    };
    const service = new TelegramBotService(
      {} as never,
      new MongoTelegramMemberAdapter({} as never),
      {} as never,
      cache as never,
    );
    return { service, cache };
  }

  it('given no stored session > then it does not write one back', async () => {
    const { service, cache } = makeWithCache(undefined);

    await service.updateLoginSession(42, { awaitingInput: null });

    expect(cache.get).toHaveBeenCalledWith('telegram_login_session_42');
    expect(cache.set).not.toHaveBeenCalled();
  });

  it('given a stored session > then it writes the merged session', async () => {
    const stored = {
      telegramUserId: 42,
      timestamp: 1,
      awaitingInput: 'email',
      email: 'a@b.co',
    };
    const { service, cache } = makeWithCache(stored);

    await service.updateLoginSession(42, { awaitingInput: null });

    expect(cache.set).toHaveBeenCalledTimes(1);
    expect(cache.set).toHaveBeenCalledWith('telegram_login_session_42', {
      ...stored,
      awaitingInput: null,
    });
  });
});

describe('TelegramBotService login session cache failures', () => {
  // storeLoginSession and deleteLoginSession return void, so no caller awaits
  // their cache calls. Each call handles its own rejection: an unhandled
  // rejection ends the process, and the api registers no handler for one.
  const telegramUserId = 987654321;
  const key = `telegram_login_session_${telegramUserId}`;
  // A store error can repeat the key it was given, and the key carries the
  // member's Telegram user ID.
  const storeError = (failedKey: string) =>
    Object.assign(new Error(`${failedKey} unavailable`), {
      name: 'CacheStoreError',
    });
  const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

  function makeWithCache({ setFails = false, delFails = false } = {}) {
    const cache = {
      get: jest.fn(async () => undefined),
      set: jest.fn(async (failedKey: string) => {
        if (setFails) throw storeError(failedKey);
      }),
      del: jest.fn(async (failedKey: string) => {
        if (delFails) throw storeError(failedKey);
      }),
    };
    const service = new TelegramBotService(
      {} as never,
      new MongoTelegramMemberAdapter({} as never),
      {} as never,
      cache as never,
    );
    return { service, cache };
  }

  let warn: jest.SpyInstance;

  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
    warn.mockRestore();
  });

  // The warning names the error's class, never its message, so no warning may
  // carry the member's Telegram user ID.
  function expectNoUserIdLogged() {
    expect(JSON.stringify(warn.mock.calls)).not.toContain(
      String(telegramUserId),
    );
  }

  it('storeLoginSession > given the cache write rejects > then it logs a warning without the user ID', async () => {
    const { service, cache } = makeWithCache({ setFails: true });

    service.storeLoginSession(telegramUserId, { telegramUserId, timestamp: 1 });
    await settle();

    expect(cache.set).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      'Telegram login session store failed (CacheStoreError)',
    );
    expectNoUserIdLogged();
  });

  it('storeLoginSession > given the delete an hour later rejects > then it logs a warning without the user ID', async () => {
    const { service, cache } = makeWithCache({ delFails: true });

    service.storeLoginSession(telegramUserId, { telegramUserId, timestamp: 1 });
    await settle();
    expect(cache.del).not.toHaveBeenCalled();

    jest.advanceTimersByTime(60 * 60 * 1000);
    await settle();

    expect(cache.del).toHaveBeenCalledWith(key);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      'Telegram login session expire failed (CacheStoreError)',
    );
    expectNoUserIdLogged();
  });

  it('deleteLoginSession > given the cache delete rejects > then it logs a warning without the user ID', async () => {
    const { service, cache } = makeWithCache({ delFails: true });

    service.deleteLoginSession(telegramUserId);
    await settle();

    expect(cache.del).toHaveBeenCalledWith(key);
    expect(warn).toHaveBeenCalledWith(
      'Telegram login session delete failed (CacheStoreError)',
    );
    expectNoUserIdLogged();
  });
});
