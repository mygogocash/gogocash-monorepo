/**
 * `mongoose.trusted` sets an enumerable symbol. Jest's `toEqual` treats that
 * symbol as part of the value, so every trusted operator clause fails equality
 * against the query shape the spec wrote. This tester compares that shape and
 * leaves the mark itself to `hasTrustedMark` assertions.
 *
 * Jest calls each tester with `this.equals`. That is the same function
 * `@jest/expect-utils` exports. Importing that package fails knip: it is not
 * a dependency of this workspace, and the lockfile must stay unchanged.
 */
const MONGOOSE_TRUSTED_MARK = 'mongoose#trustedSymbol';

type JestEquals = (
  a: unknown,
  b: unknown,
  customTesters?: EqualityTester[],
  strictCheck?: boolean,
) => boolean;

type EqualityTester = (
  this: { equals: JestEquals },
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
    // A value that is still marked is a class instance we did not copy.
    // Calling this tester again on it would recurse. `rest` still carries
    // iterableEquality and subsetEquality when Jest invoked the comparison.
    const testers: EqualityTester[] = stillMarked
      ? rest
      : [ignoreMongooseTrustedMark, ...rest];
    return this.equals(left, right, testers);
  };

(
  expect as typeof expect & {
    addEqualityTesters: (testers: EqualityTester[]) => void;
  }
).addEqualityTesters([ignoreMongooseTrustedMark]);
