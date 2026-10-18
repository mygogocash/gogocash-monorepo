import {
  isLineNotifyAvailable,
  isLineNotifyEnabled,
  lineMessagingChannelToken,
} from './line-notify-enabled';

describe('LINE_NOTIFY_ENABLED', () => {
  it('given exactly "1" > then the LINE channel is switched on', () => {
    expect(isLineNotifyEnabled({ LINE_NOTIFY_ENABLED: '1' })).toBe(true);
  });

  it.each([
    ['unset', undefined],
    ['empty', ''],
    ['zero', '0'],
    ['true', 'true'],
    ['padded', ' 1 '],
    ['yes', 'yes'],
  ])(
    'given %s > then it stays off, like every other notification switch',
    (_label, value) => {
      expect(isLineNotifyEnabled({ LINE_NOTIFY_ENABLED: value })).toBe(false);
    },
  );

  it('given the flag but no Messaging API token > then LINE is not available', () => {
    // A switched-on channel with nothing to send through would accept an
    // opt-in it can never honour.
    expect(
      isLineNotifyAvailable({
        LINE_NOTIFY_ENABLED: '1',
        LINE_MESSAGING_CHANNEL_TOKEN: '   ',
      }),
    ).toBe(false);
  });

  it('given the flag and a token > then LINE is available', () => {
    expect(
      isLineNotifyAvailable({
        LINE_NOTIFY_ENABLED: '1',
        LINE_MESSAGING_CHANNEL_TOKEN: 'synthetic-token',
      }),
    ).toBe(true);
  });

  it('given a token but the flag off > then LINE is not available', () => {
    // The support inbox already holds this token; having it must not switch
    // member notifications on by itself.
    expect(
      isLineNotifyAvailable({
        LINE_MESSAGING_CHANNEL_TOKEN: 'synthetic-token',
      }),
    ).toBe(false);
  });

  it('given a padded token > then it is trimmed, and absence reads as empty', () => {
    expect(
      lineMessagingChannelToken({ LINE_MESSAGING_CHANNEL_TOKEN: ' t ' }),
    ).toBe('t');
    expect(lineMessagingChannelToken({})).toBe('');
  });
});
