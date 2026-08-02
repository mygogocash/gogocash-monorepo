import { Platform } from "react-native";

/** Query param that asks the home screen to scroll to Top Brands. */
export const HOME_TOP_BRANDS_SECTION = "top-brands";

/** Deep link from quest tips (and similar CTAs) into home Top Brands. */
export const HOME_TOP_BRANDS_HREF = `/?section=${HOME_TOP_BRANDS_SECTION}`;

/** Matches TopBrandSection's testID (RN Web → data-testid). */
export const HOME_TOP_BRANDS_TEST_ID = "home-top-brands";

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
 * Web uses scrollIntoView; native callers should pass a ScrollView.scrollTo
 * fallback via onNativeScroll when measure data is available.
 */
export function scrollHomeTopBrandsIntoView(
  onNativeScroll?: () => void,
): void {
  if (Platform.OS === "web" && typeof document !== "undefined") {
    const node = document.querySelector(
      `[data-testid="${HOME_TOP_BRANDS_TEST_ID}"]`,
    );
    if (node && "scrollIntoView" in node) {
      (node as HTMLElement).scrollIntoView({
        behavior: "smooth",
        block: "start",
      });
      return;
    }
  }
  onNativeScroll?.();
}
