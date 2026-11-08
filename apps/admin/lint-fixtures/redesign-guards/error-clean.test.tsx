/**
 * A redesign test that builds the failures it checks for. Tests quote axios's
 * English and the generic line to prove a page never shows them, so the
 * error-words rules (#5710 E1) stay quiet in test files. Not run by vitest.
 */
export function failures(status: number) {
  return [
    new Error("Network Error"),
    new Error(`Request failed with status code ${status}`),
    "Something went wrong",
  ];
}
