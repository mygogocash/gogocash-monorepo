/**
 * Week A first-shop path (GGC-280 / GGC-281).
 *
 * Login → mint tracking link on the GoGoCash session → shop.
 * Guest shop and `continued_without_cashback` are not the default path.
 */

export type ShopNowPath = "wait" | "login_then_mint" | "mint_on_session";

export type ShopNowPathInput = {
  authReady: boolean;
  isAuthed: boolean;
  hasSessionIdentity: boolean;
};

export function decideShopNowPath(input: ShopNowPathInput): ShopNowPath {
  if (!input.authReady) {
    return "wait";
  }
  if (!input.isAuthed) {
    return "login_then_mint";
  }
  if (!input.hasSessionIdentity) {
    return "wait";
  }
  return "mint_on_session";
}

export function canResumeMintOnSession(
  input: ShopNowPathInput & { merchantReady: boolean },
): boolean {
  return decideShopNowPath(input) === "mint_on_session" && input.merchantReady;
}
