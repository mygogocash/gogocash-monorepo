import { UnauthorizedException } from '@nestjs/common';

import { validateMiniPaySiweMessage } from './minipay-siwe-message';

const ADDRESS = `0x${'a'.repeat(40)}`;
const NOW = Date.parse('2026-07-28T12:00:00.000Z');

function message(overrides: Partial<Record<string, string>> = {}) {
  return [
    `${overrides.domain ?? 'preview.gogocash.co'} wants you to sign in with your Ethereum account:`,
    overrides.address ?? ADDRESS,
    '',
    'Sign in to GoGoCash with MiniPay.',
    '',
    `URI: ${overrides.uri ?? 'https://preview.gogocash.co'}`,
    `Version: ${overrides.version ?? '1'}`,
    `Chain ID: ${overrides.chainId ?? '42220'}`,
    `Nonce: ${overrides.nonce ?? 'abc123nonce'}`,
    `Issued At: ${overrides.issuedAt ?? '2026-07-28T11:59:00.000Z'}`,
    overrides.extra ?? '',
  ]
    .filter((line, index, lines) => line || index < lines.length - 1)
    .join('\n');
}

const validate = (value: string) =>
  validateMiniPaySiweMessage({
    address: ADDRESS,
    expectedChainId: 42220,
    expectedDomains: ['preview.gogocash.co', 'app-staging.gogocash.co'],
    message: value,
    now: NOW,
  });

describe('validateMiniPaySiweMessage', () => {
  it('accepts one canonical, fresh, bound preview message', () => {
    expect(validate(message())).toMatchObject({ nonce: 'abc123nonce' });
  });

  it.each([
    ['non-canonical first line', message().replace(' wants', '.evil wants')],
    ['address mismatch', message({ address: `0x${'b'.repeat(40)}` })],
    ['HTTP URI', message({ uri: 'http://preview.gogocash.co' })],
    ['cross-alias URI', message({ uri: 'https://app-staging.gogocash.co' })],
    ['wrong chain', message({ chainId: '1' })],
    ['short nonce', message({ nonce: 'short' })],
    ['stale time', message({ issuedAt: '2026-07-28T11:50:00.000Z' })],
    ['duplicate URI', message({ extra: 'URI: https://preview.gogocash.co' })],
  ])('rejects %s', (_label, value) => {
    expect(() => validate(value)).toThrow(UnauthorizedException);
  });
});
