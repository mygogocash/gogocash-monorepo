/**
 * Deliberately wrong: a redesign test on the library's query client defaults
 * instead of the app's. Not run by vitest (`lint-fixtures/` is outside `src`).
 */
import { QueryClient } from "@tanstack/react-query";

export function libraryDefaultsClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}
