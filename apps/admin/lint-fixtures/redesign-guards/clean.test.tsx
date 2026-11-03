/**
 * A redesign test on the app's own query client. Not run by vitest
 * (`lint-fixtures/` is outside `src`); the gate must say nothing about it.
 */
import { makeQueryClient } from "@/lib/query/queryClient";
import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";

export function appClients() {
  return [makeTestQueryClient(), makeQueryClient()];
}
