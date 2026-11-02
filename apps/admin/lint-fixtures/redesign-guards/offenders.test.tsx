/**
 * Deliberately wrong: redesign tests on the library's query client defaults
 * instead of the app's, built directly, through an alias, and through a
 * namespace. Not run by vitest (`lint-fixtures/` is outside `src`).
 */
import * as RQ from "@tanstack/react-query";
import { QueryClient, QueryClient as QC } from "@tanstack/react-query";

export function libraryDefaultsClients() {
  return [
    new QueryClient({ defaultOptions: { queries: { retry: false } } }),
    new QC(),
    new RQ.QueryClient(),
  ];
}
