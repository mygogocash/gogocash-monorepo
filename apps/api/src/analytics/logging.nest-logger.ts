/**
 * Nest LoggerService that keeps console output and dual-writes to PostHog
 * Logs when {@link startPostHogLogging} has enabled the OTLP exporter.
 */

import { ConsoleLogger, type LoggerService } from '@nestjs/common';
import { currentRequestId } from '../common/request-id';
import { emitPostHogLog, isPostHogLoggingEnabled } from './logging';
import type { NestLogLevel } from './logging.config';

export class PostHogNestLogger extends ConsoleLogger implements LoggerService {
  override log(message: unknown, ...optionalParams: unknown[]): void {
    super.log(message, ...optionalParams);
    this.forward('log', message, optionalParams);
  }

  override error(message: unknown, ...optionalParams: unknown[]): void {
    super.error(message, ...optionalParams);
    this.forward('error', message, optionalParams);
  }

  override warn(message: unknown, ...optionalParams: unknown[]): void {
    super.warn(message, ...optionalParams);
    this.forward('warn', message, optionalParams);
  }

  override debug(message: unknown, ...optionalParams: unknown[]): void {
    super.debug?.(message, ...optionalParams);
    this.forward('debug', message, optionalParams);
  }

  override verbose(message: unknown, ...optionalParams: unknown[]): void {
    super.verbose?.(message, ...optionalParams);
    this.forward('verbose', message, optionalParams);
  }

  private forward(
    level: NestLogLevel,
    message: unknown,
    optionalParams: unknown[],
  ): void {
    if (!isPostHogLoggingEnabled()) {
      return;
    }
    const context =
      typeof optionalParams[optionalParams.length - 1] === 'string'
        ? (optionalParams[optionalParams.length - 1] as string)
        : undefined;
    // #5710 E2: a line written while a request's work runs carries its
    // x-request-id, so the admin's "Ref: <id>" finds every line for it.
    const requestId = currentRequestId();
    emitPostHogLog({
      level,
      message: typeof message === 'string' ? message : String(message),
      context,
      ...(requestId ? { attributes: { request_id: requestId } } : {}),
    });
  }
}

/**
 * When PostHog logs are enabled, return a Nest logger that dual-writes.
 * Otherwise return undefined so Nest keeps its default console logger.
 */
export function resolveNestLoggerForPostHog(): LoggerService | undefined {
  if (!isPostHogLoggingEnabled()) {
    return undefined;
  }
  return new PostHogNestLogger();
}
