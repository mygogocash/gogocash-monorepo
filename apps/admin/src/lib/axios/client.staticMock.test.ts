// @vitest-environment happy-dom
/**
 * The static review build's mock path (#5708): with the static-export marker
 * and no API URL, the axios client answers from `handleMockApiRequest` in the
 * browser. A status the client refuses must reject, as it does through
 * `/api/mock` in `npm run dev` and through the API itself, so a page shows its
 * error state for a 404 instead of reading `{ message }` as its rows.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

let marker: HTMLMetaElement;

beforeAll(() => {
  vi.stubEnv("NEXT_PUBLIC_API_URL", "");
  marker = document.createElement("meta");
  marker.name = "gogocash-static-export";
  marker.content = "1";
  document.head.append(marker);
});

afterAll(() => {
  marker.remove();
  vi.unstubAllEnvs();
});

describe("axios client, static review build", () => {
  it("given a route the mock serves > then resolves with its data", async () => {
    const { fetcher } = await import("./client");
    const rows = await fetcher("/admin/catalog/shops");
    expect(Array.isArray(rows)).toBe(true);
  });

  it("given a route the mock does not serve (404) > then rejects with the response, as over HTTP", async () => {
    const { fetcher } = await import("./client");
    await expect(fetcher("/admin/no-such-route")).rejects.toMatchObject({
      status: 404,
      data: { message: expect.any(String) },
    });
  });

  it("given validateStatus that accepts every status > then resolves, as axios does", async () => {
    const { default: client } = await import("./client");
    const res = await client.get("/admin/no-such-route", {
      validateStatus: () => true,
    });
    expect(res.status).toBe(404);
  });
});
