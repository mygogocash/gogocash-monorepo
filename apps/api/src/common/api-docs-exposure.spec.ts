import { shouldExposeApiDocs } from './api-docs-exposure';

describe('shouldExposeApiDocs', () => {
  it('exposes docs in development', () => {
    expect(
      shouldExposeApiDocs({ nodeEnv: 'development', enableApiDocs: undefined }),
    ).toBe(true);
  });

  it('exposes docs in test', () => {
    expect(
      shouldExposeApiDocs({ nodeEnv: 'test', enableApiDocs: undefined }),
    ).toBe(true);
  });

  it('exposes docs when NODE_ENV is unset (staging/preview default)', () => {
    expect(
      shouldExposeApiDocs({ nodeEnv: undefined, enableApiDocs: undefined }),
    ).toBe(true);
  });

  it('hides docs in production by default', () => {
    expect(
      shouldExposeApiDocs({ nodeEnv: 'production', enableApiDocs: undefined }),
    ).toBe(false);
  });

  it('hides docs in production when the opt-in flag is anything but "1"', () => {
    expect(
      shouldExposeApiDocs({ nodeEnv: 'production', enableApiDocs: '0' }),
    ).toBe(false);
    expect(
      shouldExposeApiDocs({ nodeEnv: 'production', enableApiDocs: 'true' }),
    ).toBe(false);
    expect(
      shouldExposeApiDocs({ nodeEnv: 'production', enableApiDocs: '' }),
    ).toBe(false);
  });

  it('exposes docs in production only with the explicit ENABLE_API_DOCS=1 opt-in', () => {
    expect(
      shouldExposeApiDocs({ nodeEnv: 'production', enableApiDocs: '1' }),
    ).toBe(true);
    expect(
      shouldExposeApiDocs({ nodeEnv: 'production', enableApiDocs: ' 1 ' }),
    ).toBe(true);
  });
});
