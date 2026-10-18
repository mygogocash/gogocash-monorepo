import { LINE_PUSH_URL } from 'src/support-inbox/support-provider-client';
import {
  LINE_NOTIFY_MAX_TEXT_LENGTH,
  LINE_NOTIFY_TIMEOUT_MS,
  LineNotifyTransport,
} from './line-notify.transport';

/**
 * The LINE send for member notifications: one Messaging API Push to one
 * member, through the same `pushLineText` client the support inbox uses.
 */
describe('LineNotifyTransport', () => {
  const okPost = () => jest.fn().mockResolvedValue({ ok: true, status: 200 });

  beforeEach(() => {
    process.env.LINE_MESSAGING_CHANNEL_TOKEN = 'synthetic-channel-token';
  });

  afterEach(() => {
    delete process.env.LINE_MESSAGING_CHANNEL_TOKEN;
  });

  it('given a member and a text > then it is one Push to that member, bounded by a timeout', async () => {
    const post = okPost();
    const transport = new LineNotifyTransport();

    await expect(
      transport.pushText(
        'U1234567890abcdef',
        'Your withdrawal is approved',
        post,
      ),
    ).resolves.toBe(true);

    expect(post).toHaveBeenCalledTimes(1);
    const [url, init] = post.mock.calls[0];
    // Push, never broadcast, multicast or narrowcast (LINE policy).
    expect(url).toBe(LINE_PUSH_URL);
    expect(init.headers.Authorization).toBe('Bearer synthetic-channel-token');
    expect(JSON.parse(init.body)).toEqual({
      to: 'U1234567890abcdef',
      messages: [{ type: 'text', text: 'Your withdrawal is approved' }],
    });
    // A hung LINE call must not hold up the money path that dispatched it.
    expect(init.timeoutMs).toBe(LINE_NOTIFY_TIMEOUT_MS);
  });

  it('given LINE refuses the push > then it reports false instead of throwing', async () => {
    const post = jest.fn().mockResolvedValue({ ok: false, status: 400 });

    await expect(
      new LineNotifyTransport().pushText('U1', 'hello', post),
    ).resolves.toBe(false);
  });

  it('given the network fails > then it reports false instead of throwing', async () => {
    const post = jest.fn().mockRejectedValue(new Error('socket hang up'));

    await expect(
      new LineNotifyTransport().pushText('U1', 'hello', post),
    ).resolves.toBe(false);
  });

  it('given no channel token > then nothing is sent', async () => {
    delete process.env.LINE_MESSAGING_CHANNEL_TOKEN;
    const post = okPost();

    await expect(
      new LineNotifyTransport().pushText('U1', 'hello', post),
    ).resolves.toBe(false);
    expect(post).not.toHaveBeenCalled();
  });

  it('given a blank recipient or text > then nothing is sent', async () => {
    const post = okPost();
    const transport = new LineNotifyTransport();

    await expect(transport.pushText('  ', 'hello', post)).resolves.toBe(false);
    await expect(transport.pushText('U1', '   ', post)).resolves.toBe(false);
    expect(post).not.toHaveBeenCalled();
  });

  it('given a text over the LINE limit > then it is cut to fit rather than refused', async () => {
    const post = okPost();

    await new LineNotifyTransport().pushText('U1', 'x'.repeat(6000), post);

    const sent = JSON.parse(post.mock.calls[0][1].body).messages[0].text;
    expect(sent).toHaveLength(LINE_NOTIFY_MAX_TEXT_LENGTH);
  });
});
