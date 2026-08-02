import {
  registerDecorator,
  type ValidationArguments,
  type ValidationOptions,
} from 'class-validator';

const CALENDAR_DAY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * True for a `YYYY-MM-DD` string that names a day that actually exists.
 *
 * The regex alone accepts `2026-02-31`; `Date.UTC` would silently roll that to
 * 3 March, shifting a campaign window by two days with nothing failing. The
 * round-trip check rejects it instead.
 */
export function isRealCalendarDay(value: string): boolean {
  const match = CALENDAR_DAY_PATTERN.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const probe = new Date(Date.UTC(year, month - 1, day));
  return (
    probe.getUTCFullYear() === year &&
    probe.getUTCMonth() === month - 1 &&
    probe.getUTCDate() === day
  );
}

/** `''` (unset) or a real `YYYY-MM-DD` calendar day. */
export function IsCalendarDayOrEmpty(options?: ValidationOptions) {
  return function (target: object, propertyName: string): void {
    registerDecorator({
      name: 'isCalendarDayOrEmpty',
      target: target.constructor,
      propertyName,
      options,
      validator: {
        validate(value: unknown): boolean {
          if (typeof value !== 'string') return false;
          return value === '' || isRealCalendarDay(value);
        },
        defaultMessage(args: ValidationArguments): string {
          return `${args.property} must be an existing calendar day in YYYY-MM-DD form, or "" for unset`;
        },
      },
    });
  };
}

/**
 * `''` or an absolute `http(s)` URL.
 *
 * Scheme is allow-listed rather than merely "absolute": `javascript:` and
 * `data:` parse fine as URLs and would be handed to the app as a destination
 * or an <img> source.
 */
export function isAbsoluteHttpUrl(value: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  return parsed.protocol === 'http:' || parsed.protocol === 'https:';
}

export function IsHttpUrlOrEmpty(options?: ValidationOptions) {
  return function (target: object, propertyName: string): void {
    registerDecorator({
      name: 'isHttpUrlOrEmpty',
      target: target.constructor,
      propertyName,
      options,
      validator: {
        validate(value: unknown): boolean {
          if (typeof value !== 'string') return false;
          return value === '' || isAbsoluteHttpUrl(value);
        },
        defaultMessage(args: ValidationArguments): string {
          return `${args.property} must be an absolute http(s) URL, or "" for unset`;
        },
      },
    });
  };
}

type EndWindowShape = { startDate?: unknown; endForever?: unknown };

/**
 * When `endForever` is false, `endDate` must be present and not before
 * `startDate`. Cross-field, so it cannot live on a single-property decorator
 * set — hence the object access via `args.object`.
 *
 * `YYYY-MM-DD` sorts lexicographically, so `<` is the calendar comparison.
 */
export function IsEndDateConsistent(options?: ValidationOptions) {
  return function (target: object, propertyName: string): void {
    registerDecorator({
      name: 'isEndDateConsistent',
      target: target.constructor,
      propertyName,
      options,
      validator: {
        validate(value: unknown, args: ValidationArguments): boolean {
          const object = args.object as EndWindowShape;
          if (object.endForever !== false) return true;
          if (typeof value !== 'string' || !isRealCalendarDay(value)) {
            return false;
          }
          const start = object.startDate;
          if (typeof start !== 'string' || start === '') return true;
          if (!isRealCalendarDay(start)) return true; // startDate reports its own error
          return value >= start;
        },
        defaultMessage(): string {
          return 'endDate is required when endForever is false, and must not be earlier than startDate';
        },
      },
    });
  };
}

/** Every non-empty `id` in the set must be distinct. */
export function HasUniquePopupIds(options?: ValidationOptions) {
  return function (target: object, propertyName: string): void {
    registerDecorator({
      name: 'hasUniquePopupIds',
      target: target.constructor,
      propertyName,
      options,
      validator: {
        validate(value: unknown): boolean {
          if (!Array.isArray(value)) return true; // @IsArray reports that
          const ids = value
            .map((item) => (item as { id?: unknown })?.id)
            .filter((id): id is string => typeof id === 'string' && id !== '');
          return new Set(ids).size === ids.length;
        },
        defaultMessage(): string {
          return 'popup ids must be unique within the set';
        },
      },
    });
  };
}

type ArtworkShape = {
  imageDesktop?: unknown;
  imageMobile?: unknown;
};

/**
 * Enabled popups must have at least one artwork URL. Disabled rows may stay
 * empty so operators can draft or clear a campaign without a silent no-op.
 */
export function IsEnabledRequiresArtwork(options?: ValidationOptions) {
  return function (target: object, propertyName: string): void {
    registerDecorator({
      name: 'isEnabledRequiresArtwork',
      target: target.constructor,
      propertyName,
      options,
      validator: {
        validate(value: unknown, args: ValidationArguments): boolean {
          if (value !== true) return true;
          const object = args.object as ArtworkShape;
          const desktop =
            typeof object.imageDesktop === 'string'
              ? object.imageDesktop.trim()
              : '';
          const mobile =
            typeof object.imageMobile === 'string'
              ? object.imageMobile.trim()
              : '';
          return desktop.length > 0 || mobile.length > 0;
        },
        defaultMessage(): string {
          return 'enabled popups require desktop or mobile artwork; uncheck Enabled to save without images';
        },
      },
    });
  };
}
