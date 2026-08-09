import { TelegramBotService } from './telegram-bot.service';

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
    {} as never,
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
