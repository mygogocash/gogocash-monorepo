import {
  registerDecorator,
  type ValidationArguments,
  type ValidationOptions,
} from 'class-validator';
import {
  FLOATING_WIDGET_LINK_KINDS,
  FLOATING_WIDGET_URL_MAX_LENGTH,
  parseIsoInstantMs,
} from '@gogocash/contracts';

/** Long enough for any `shop:<offerId>` / `category:<name>` key. */
const FLOATING_WIDGET_DESTINATION_MAX_LENGTH = 200;

/**
 * The link is exactly `{ kind: 'app', destination }` or
 * `{ kind: 'external', url }` with bounded strings — no extra keys. The
 * semantic check (closed destination key, https URL) is the contract's
 * `validateFloatingWidget`, run by the service, so there is one rule set.
 */
function isFloatingWidgetLinkShape(value: unknown): boolean {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const link = value as Record<string, unknown>;
  const keys = Object.keys(link).sort().join(',');
  if (!(FLOATING_WIDGET_LINK_KINDS as readonly unknown[]).includes(link.kind)) {
    return false;
  }
  if (link.kind === 'app') {
    return (
      keys === 'destination,kind' &&
      typeof link.destination === 'string' &&
      link.destination.length <= FLOATING_WIDGET_DESTINATION_MAX_LENGTH
    );
  }
  return (
    keys === 'kind,url' &&
    typeof link.url === 'string' &&
    link.url.length <= FLOATING_WIDGET_URL_MAX_LENGTH
  );
}

export function IsFloatingWidgetLinkShape(options?: ValidationOptions) {
  return function (target: object, propertyName: string): void {
    registerDecorator({
      name: 'isFloatingWidgetLinkShape',
      target: target.constructor,
      propertyName,
      options,
      validator: {
        validate: (value: unknown) => isFloatingWidgetLinkShape(value),
        defaultMessage(args: ValidationArguments): string {
          return `${args.property} must be { kind: "app", destination } or { kind: "external", url } with no other keys`;
        },
      },
    });
  };
}

/**
 * An ISO-8601 instant with an explicit `Z` or `±hh:mm` offset. Local times are
 * refused so no parser ever falls back to the server's timezone; the admin
 * editor labels the market timezone and sends its offset.
 */
export function IsIsoInstantWithOffset(options?: ValidationOptions) {
  return function (target: object, propertyName: string): void {
    registerDecorator({
      name: 'isIsoInstantWithOffset',
      target: target.constructor,
      propertyName,
      options,
      validator: {
        validate: (value: unknown) =>
          typeof value === 'string' && parseIsoInstantMs(value) !== null,
        defaultMessage(args: ValidationArguments): string {
          return `${args.property} must be an ISO-8601 instant with a Z or ±hh:mm offset`;
        },
      },
    });
  };
}
