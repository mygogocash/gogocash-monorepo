import { UnauthorizedException } from '@nestjs/common';

const SIWE_FIRST_LINE =
  /^([a-z0-9.-]+(?::[0-9]{1,5})?) wants you to sign in with your Ethereum account:$/i;
const SIWE_NONCE = /^[A-Za-z0-9]{8,64}$/;
const SIWE_MAX_AGE_MS = 5 * 60_000;
const SIWE_MAX_FUTURE_SKEW_MS = 60_000;

function rejectSiwe(): never {
  throw new UnauthorizedException(
    "We couldn't verify your wallet sign-in. Please reconnect your wallet and try again.",
  );
}

function requireSingleField(lines: string[], field: string): string {
  const prefix = `${field}:`;
  const caseInsensitivePrefix = prefix.toLowerCase();
  const matching = lines.filter((line) =>
    line.toLowerCase().startsWith(caseInsensitivePrefix),
  );
  if (matching.length !== 1 || !matching[0].startsWith(prefix)) {
    rejectSiwe();
  }
  const value = matching[0].slice(prefix.length).trim();
  if (!value) rejectSiwe();
  return value;
}

export function validateMiniPaySiweMessage(input: {
  address: string;
  expectedChainId: number;
  expectedDomains: readonly string[];
  message: string;
  now?: number;
}): { issuedAt: Date; nonce: string } {
  const { address, expectedChainId, message } = input;
  if (
    !message ||
    message.length > 4096 ||
    message.includes('\r') ||
    !Number.isSafeInteger(expectedChainId) ||
    expectedChainId < 1
  ) {
    rejectSiwe();
  }

  const expectedDomains = [
    ...new Set(
      input.expectedDomains
        .map((domain) => domain.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
  if (expectedDomains.length === 0) rejectSiwe();

  const lines = message.split('\n');
  const firstLine = SIWE_FIRST_LINE.exec(lines[0] ?? '');
  const messageAddress = (lines[1] ?? '').trim();
  if (
    !firstLine ||
    !/^0x[0-9a-fA-F]{40}$/.test(messageAddress) ||
    messageAddress.toLowerCase() !== address.trim().toLowerCase()
  ) {
    rejectSiwe();
  }

  const domain = firstLine[1].toLowerCase();
  if (!expectedDomains.includes(domain)) rejectSiwe();

  const uriValue = requireSingleField(lines, 'URI');
  const version = requireSingleField(lines, 'Version');
  const chainIdValue = requireSingleField(lines, 'Chain ID');
  const nonce = requireSingleField(lines, 'Nonce');
  const issuedAtValue = requireSingleField(lines, 'Issued At');

  let uri: URL;
  try {
    uri = new URL(uriValue);
  } catch {
    rejectSiwe();
  }
  if (
    uri.protocol !== 'https:' ||
    uri.username ||
    uri.password ||
    uri.host.toLowerCase() !== domain ||
    !expectedDomains.includes(uri.host.toLowerCase()) ||
    version !== '1' ||
    !/^[0-9]+$/.test(chainIdValue) ||
    Number(chainIdValue) !== expectedChainId ||
    !SIWE_NONCE.test(nonce)
  ) {
    rejectSiwe();
  }

  const issuedAt = new Date(issuedAtValue);
  if (Number.isNaN(issuedAt.getTime())) rejectSiwe();
  const ageMs = (input.now ?? Date.now()) - issuedAt.getTime();
  if (ageMs < -SIWE_MAX_FUTURE_SKEW_MS || ageMs > SIWE_MAX_AGE_MS) {
    rejectSiwe();
  }

  return { issuedAt, nonce };
}
