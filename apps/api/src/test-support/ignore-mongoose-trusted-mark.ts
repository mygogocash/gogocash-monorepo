import { equals, iterableEquality } from '@jest/expect-utils';

/**
 * `mongoose.trusted` sets an enumerable symbol. Jest's `toEqual` treats that
 * symbol as part of the value, so every trusted operator clause fails equality
 * against the query shape the spec wrote. This tester compares that shape and
 * leaves the mark itself to `hasTrustedMark` assertions.
 */
const MONGOOSE_TRUSTED_MARK = 'mongoose#trustedSymbol';

type EqualityTester = (
  this: { equals: typeof equals },
  a: unknown,
  b: unknown,
  customTesters: EqualityTester[],
) => boolean | undefined;

function trustedMark(value: object): symbol | undefined {
  return Object.getOwnPropertySymbols(value).find(
    (symbol) => symbol.description === MONGOOSE_TRUSTED_MARK,
  );
}

function hasTrustedMark(value: unknown): value is object {
  return (
    value !== null && typeof value === 'object' && trustedMark(value) != null
  );
}

/** Shallow copy with the mark removed. Class instances are returned as-is. */
function withoutTrustedMark(value: unknown): unknown {
  if (!hasTrustedMark(value)) return value;
  const mark = trustedMark(value);
  if (Array.isArray(value)) {
    const copy = value.slice() as unknown[];
    for (const symbol of Object.getOwnPropertySymbols(value)) {
      if (symbol === mark) continue;
      (copy as unknown as Record<symbol, unknown>)[symbol] = (
        value as unknown as Record<symbol, unknown>
      )[symbol];
    }
    return copy;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return value;
  const copy: Record<string | symbol, unknown> = {};
  for (const key of Object.keys(value)) {
    copy[key] = (value as Record<string, unknown>)[key];
  }
  for (const symbol of Object.getOwnPropertySymbols(value)) {
    if (symbol === mark) continue;
    copy[symbol] = (value as Record<symbol, unknown>)[symbol];
  }
  return copy;
}

const ignoreMongooseTrustedMark: EqualityTester =
  function ignoreMongooseTrustedMark(a, b, customTesters) {
    if (!hasTrustedMark(a) && !hasTrustedMark(b)) return undefined;
    const left = withoutTrustedMark(a);
    const right = withoutTrustedMark(b);
    // Keep subsetEquality and the other testers Jest passed in. Replacing
    // them makes toMatchObject require a full equal match.
    const rest = (customTesters ?? []).filter(
      (tester) => tester !== ignoreMongooseTrustedMark,
    );
    const stillMarked = hasTrustedMark(left) || hasTrustedMark(right);
    const testers: EqualityTester[] = stillMarked
      ? rest.length > 0
        ? rest
        : [iterableEquality as EqualityTester]
      : [ignoreMongooseTrustedMark, ...rest];
    return equals(left, right, testers);
  };

(
  expect as typeof expect & {
    addEqualityTesters: (testers: EqualityTester[]) => void;
  }
).addEqualityTesters([ignoreMongooseTrustedMark]);
