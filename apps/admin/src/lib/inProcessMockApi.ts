import type { MockApiInput, MockApiResult } from "@/lib/mockApiCore";

/**
 * The one door to the mock API answered inside the browser, for the static
 * review build (the static-export marker and no API URL). The fetch shim,
 * `ApiClient` and the axios client's adapter all call it, so the in-process
 * paths share one seam; `/api/mock` over HTTP stays the only other caller of
 * `handleMockApiRequest` (`inProcessMockApi.test.ts` pins both).
 *
 * The mock API is about 400 KB of source and only static review builds or
 * mock mode ever call it, so it loads on demand and stays out of every real
 * page.
 */
export async function answerMockApiInProcess(
  input: MockApiInput,
): Promise<MockApiResult> {
  const { handleMockApiRequest } = await import("@/lib/mockApiCore");
  return handleMockApiRequest(input);
}
