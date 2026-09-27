import { Platform } from "react-native";

/** Query param that asks the home screen to scroll to Top Brands. */
export const HOME_TOP_BRANDS_SECTION = "top-brands";

/** Deep link from quest tips (and similar CTAs) into home Top Brands. */
export const HOME_TOP_BRANDS_HREF = `/?section=${HOME_TOP_BRANDS_SECTION}`;

/** Matches TopBrandSection's testID (RN Web → data-testid). */
export const HOME_TOP_BRANDS_TEST_ID = "home-top-brands";

/** Matches the v2 shell's HomeV2BrandRail testID. */
export const HOME_V2_TOP_BRANDS_TEST_ID = "home-v2-top-brands";

/** Whichever Top Brands block the current shell renders. */
const HOME_TOP_BRANDS_SELECTOR = [
  HOME_TOP_BRANDS_TEST_ID,
  HOME_V2_TOP_BRANDS_TEST_ID,
]
  .map((testID) => `[data-testid="${testID}"]`)
  .join(", ");

export function isHomeTopBrandsSection(
  value: string | string[] | undefined,
): boolean {
  if (Array.isArray(value)) {
    return value.includes(HOME_TOP_BRANDS_SECTION);
  }
  return value === HOME_TOP_BRANDS_SECTION;
}

/**
 * Scroll the Top Brands block into view after a home deep link.
 * Web uses scrollIntoView on the legacy or v2 block; native callers pass a
 * ScrollView.scrollTo fallback via onNativeScroll. The fallback never runs on
 * web: it relies on findNodeHandle, which react-native-web does not support.
 */
export function scrollHomeTopBrandsIntoView(
  onNativeScroll?: () => void,
): void {
  if (Platform.OS === "web") {
    if (typeof document === "undefined") return;
    const node = document.querySelector(HOME_TOP_BRANDS_SELECTOR);
    if (node && "scrollIntoView" in node) {
      (node as HTMLElement).scrollIntoView({
        behavior: "smooth",
        block: "start",
      });
    }
    return;
  }
  onNativeScroll?.();
}
