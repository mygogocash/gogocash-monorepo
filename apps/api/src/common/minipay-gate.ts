import { ServiceUnavailableException } from '@nestjs/common';

/** MiniPay is opt-in per environment; missing/typo values fail closed. */
export function isMiniPayEnabled(
  raw: string | undefined = process.env.MINIPAY_ENABLED,
): boolean {
  return raw === 'true';
}

export function assertMiniPayEnabled(
  raw: string | undefined = process.env.MINIPAY_ENABLED,
): void {
  if (!isMiniPayEnabled(raw)) {
    throw new ServiceUnavailableException(
      'MiniPay is not available on this environment.',
    );
  }
}
