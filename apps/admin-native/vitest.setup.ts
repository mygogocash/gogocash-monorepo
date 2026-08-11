/**
 * Unmount rendered trees between tests.
 *
 * @testing-library/react only auto-cleans when vitest runs with `globals: true`.
 * This suite does not, so without an explicit cleanup every render accumulates
 * in document.body and queries start matching elements left over from earlier
 * tests — which surfaces as a confusing "found multiple elements" on a
 * component that renders exactly one.
 */
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

import { __resetTestEnvironment } from "@admin/test-support/reactNativeStub";

afterEach(() => {
  cleanup();
  // Vitest isolates per FILE, not per test. Without this, a test that switches
  // the OS scheme to dark or resizes the window leaks into the next test in the
  // same file.
  __resetTestEnvironment();
});
