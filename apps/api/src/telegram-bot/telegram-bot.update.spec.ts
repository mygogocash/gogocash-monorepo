import { TelegramBotUpdate } from './telegram-bot.update';

/**
 * Telegraf awaits each handler and passes a rejection to the bot's error
 * handler, which nestjs-telegraf sets to log it. A handler that starts a send
 * without awaiting it leaves the send's rejection unhandled instead, and an
 * unhandled rejection ends the process: the api registers no handler for one.
 */
function makeUpdate(openWebApp: jest.Mock) {
  const update = new TelegramBotUpdate({ openWebApp } as never);
  const ctx = {
    from: { id: 7, first_name: 'Ann' },
    chat: { id: 70 },
    reply: jest.fn(async () => ({})),
  };
  return { update, ctx };
}

describe('TelegramBotUpdate app link', () => {
  const failure = new Error('send failed');

  it('onOpenApp > given the send succeeds > then it sends the app link to the chat', async () => {
    const openWebApp = jest.fn(async () => undefined);
    const { update, ctx } = makeUpdate(openWebApp);

    await update.onOpenApp(ctx as never);

    expect(openWebApp).toHaveBeenCalledTimes(1);
    expect(openWebApp).toHaveBeenCalledWith(70, expect.any(String));
  });

  it('onOpenApp > given the send rejects > then the handler rejects with that error', async () => {
    const { update, ctx } = makeUpdate(
      jest.fn(async () => {
        throw failure;
      }),
    );

    await expect(update.onOpenApp(ctx as never)).rejects.toBe(failure);
  });

  it('onStart > given the app link send rejects > then the handler rejects after the greeting', async () => {
    const { update, ctx } = makeUpdate(
      jest.fn(async () => {
        throw failure;
      }),
    );

    await expect(update.onStart(ctx as never)).rejects.toBe(failure);
    expect(ctx.reply).toHaveBeenCalledTimes(1);
  });
});
