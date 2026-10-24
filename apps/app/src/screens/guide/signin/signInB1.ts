/**
 * Sign-in B1 on top of design B (owner, 2026-10-24: "B use the current design
 * + B1"): LINE first when the member shops in Thailand, and Welcome back for a
 * member who last signed in on this phone.
 *
 * Both sit behind one PostHog UI flag, OFF by default, so the owner turns them
 * on without a release (`gogocash-feature-flags`: PostHog flags are reversible
 * UI only). The invite code on the Sign up tab and the sentence-case words are
 * NOT behind it: the invite field decides whether an inviter is credited, which
 * a PostHog flag must never gate, and the words are a plain copy fix.
 *
 * The screen reads the flag ONCE, synchronously, when it mounts (`getUiFlag`,
 * not the `useUiFlag` subscription), as the onboarding gate does: flags cached
 * from an earlier launch apply at once, and flags that load later wait for the
 * next visit rather than moving LINE or swapping in Welcome back under a member
 * who has started typing.
 */
export const SIGNIN_B1_FLAG_KEY = "signin-b1-v1";
export const SIGNIN_B1_FLAG_VARIANTS = ["off", "on"] as const;
export type SignInB1Flag = (typeof SIGNIN_B1_FLAG_VARIANTS)[number];
export const SIGNIN_B1_FLAG_DEFAULT: SignInB1Flag = "off";

/** Thai vowels written before their consonant: never an initial on their own. */
const THAI_LEADING_VOWEL = /^[\u0E40-\u0E44]/u;

/** The letter on Welcome back's avatar: the name's first letter (its consonant, for a Thai name). */
export function welcomeInitial(name: string): string {
  const letters = Array.from(name.trim().replace(THAI_LEADING_VOWEL, ""));
  return (letters[0] ?? "").toLocaleUpperCase();
}

/**
 * LINE first in Thailand, where most members already sign in with it. `region`
 * is the shopping region (`useRegion().region`), the same value registration
 * sends as `market`. Every other market, and a Thai device without LINE, keeps
 * the order it already had (the same array comes back).
 */
export function orderSignInProviders<T extends { id: string }>(
  providers: readonly T[],
  region: string,
): readonly T[] {
  if (region !== "TH") return providers;
  const index = providers.findIndex((provider) => provider.id === "line");
  if (index <= 0) return providers;
  return [providers[index], ...providers.slice(0, index), ...providers.slice(index + 1)];
}
