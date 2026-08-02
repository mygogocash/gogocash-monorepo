import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from './local-mongo-uri';

describe('optionalLocalMongoUri', () => {
  it.each([
    undefined,
    '',
    'not-a-uri',
    'mongodb+srv://cluster.example.com/gogocash',
    'mongodb://mongo-staging.railway.internal/gogocash',
    'mongodb://prod.example.com/gogocash',
  ])(
    'disables optional Mongo tests for absent, invalid, or hosted URI %p',
    (uri) => {
      expect(optionalLocalMongoUri(uri)).toBeUndefined();
    },
  );

  it.each([
    'mongodb://localhost:27019',
    'mongodb://127.0.0.1:27019/test',
    'mongodb://[::1]:27019/test',
  ])('accepts an explicit loopback test URI %s', (uri) => {
    expect(optionalLocalMongoUri(uri)).toBe(new URL(uri).toString());
  });

  // A provided-but-rejected URI is the confusing case: the operator believes
  // they enabled the suite, it skips anyway, and the run is green with no
  // signal. Unset must stay silent — that is the expected CI state.
  describe('rejection visibility', () => {
    let warn: jest.SpyInstance;

    beforeEach(() => {
      warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    });

    afterEach(() => {
      warn.mockRestore();
    });

    it.each([undefined, '', '   '])(
      'stays silent for an unset URI %p',
      (uri) => {
        expect(optionalLocalMongoUri(uri)).toBeUndefined();
        expect(warn).not.toHaveBeenCalled();
      },
    );

    it('warns when a non-loopback host is supplied', () => {
      expect(
        optionalLocalMongoUri('mongodb://mongo-prod.example.com/gogocash'),
      ).toBeUndefined();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).toMatch(/mongo-prod\.example\.com/);
      expect(warn.mock.calls[0][0]).toMatch(/SKIPPED/);
    });

    // Credentials must never reach the log — only the deciding hostname.
    it('never echoes the URI itself', () => {
      optionalLocalMongoUri('mongodb://user:hunter2@shared.example.net/db');
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).not.toContain('hunter2');
      expect(warn.mock.calls[0][0]).not.toContain('user:');
    });
  });

  it('replaces only the database path for an isolated suite database', () => {
    expect(
      localMongoDatabaseUri(
        'mongodb://127.0.0.1:27019/original?retryWrites=false',
        'isolated_339',
      ),
    ).toBe('mongodb://127.0.0.1:27019/isolated_339?retryWrites=false');
  });
});
