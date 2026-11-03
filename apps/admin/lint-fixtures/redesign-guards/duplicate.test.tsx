/**
 * One finding written twice, so the meta-test can check the baseline counts
 * copies: a baseline that knows one copy still fails on the second. Not run by
 * vitest (`lint-fixtures/` is outside `src`).
 */
import { QueryClient } from "@tanstack/react-query";

export function twoCopies() {
  return [new QueryClient(), new QueryClient()];
}
