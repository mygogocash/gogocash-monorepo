// @vitest-environment happy-dom
/**
 * #5710 E2: `apiClient` throws its own error, so the failed response's
 * headers are gone by the time a page hands it to the error kit. It carries
 * the API's correlation id (`x-request-id`) as `requestId`, so the kit's
 * "Ref: <id>" shows for these failures too.
 *
 * Every method that turns an axios failure into an `ApiError` keeps the id
 * (review round 1, M1): `request()` and the four multipart writes that call
 * axios themselves. The answers go through the real axios with a stub
 * adapter (round 1, L3), so the response headers reach `apiClient` as the
 * `AxiosHeaders` instance a real failure carries, never as a plain object.
 */
import axios, {
  AxiosError,
  AxiosHeaders,
  type AxiosAdapter,
  type AxiosResponse,
} from "axios";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { describeError } from "@/redesign/ui/errorCases";

type ApiClient = (typeof import("./api"))["apiClient"];

const ID = "3f2b8c1e-9d4a-4e6b-8a7c-1d2e3f4a5b6c";

let apiClient: ApiClient;
const realAdapter = axios.defaults.adapter;
const realApiUrl = process.env.NEXT_PUBLIC_API_URL;

beforeAll(async () => {
  process.env.NEXT_PUBLIC_API_URL = "http://localhost:8080";
  ({ apiClient } = await import("./api"));
});

afterAll(() => {
  if (realApiUrl === undefined) delete process.env.NEXT_PUBLIC_API_URL;
  else process.env.NEXT_PUBLIC_API_URL = realApiUrl;
});

afterEach(() => {
  axios.defaults.adapter = realAdapter;
  vi.restoreAllMocks();
});

/**
 * The server's answer, as a real adapter reports it: a status outside 2xx
 * rejects with axios's own error, and axios turns the raw headers into
 * `AxiosHeaders` on the way out (`dispatchRequest`).
 */
function answerWith(
  status: number,
  headers: Record<string, string>,
  data: unknown = { statusCode: status, message: "Not for this role" },
): void {
  const adapter: AxiosAdapter = async (config) => {
    const response: AxiosResponse = {
      data,
      status,
      statusText: "",
      headers,
      config,
      request: {},
    };
    throw new AxiosError(
      `Request failed with status code ${status}`,
      status >= 500 ? AxiosError.ERR_BAD_RESPONSE : AxiosError.ERR_BAD_REQUEST,
      config,
      {},
      response,
    );
  };
  axios.defaults.adapter = adapter;
}

function form(): FormData {
  const fd = new FormData();
  fd.append("brand_name", "Lazada");
  return fd;
}

const LOGO = {
  logo: new File(["x"], "logo.png", { type: "image/png" }),
  banner: null,
};

/** Every apiClient method that turns an axios failure into an ApiError. */
const METHODS: ReadonlyArray<[string, () => Promise<unknown>]> = [
  ["request() (getProfile)", () => apiClient.getProfile("t")],
  ["uploadBrandMedia", () => apiClient.uploadBrandMedia("b1", LOGO)],
  ["uploadOfferMedia", () => apiClient.uploadOfferMedia("o1", LOGO)],
  [
    "createBrandFromAffiliate",
    () => apiClient.createBrandFromAffiliate(form()),
  ],
  ["createCanonicalBrand", () => apiClient.createCanonicalBrand(form())],
];

describe("the stub answers the way a real axios failure does", () => {
  it("the rejection's headers are an AxiosHeaders instance, not a plain object", async () => {
    answerWith(500, { "x-request-id": ID });

    const raw = await axios
      .get("http://localhost:8080/x")
      .catch((e: unknown) => e);

    expect(axios.isAxiosError(raw)).toBe(true);
    expect((raw as AxiosError).response?.headers).toBeInstanceOf(AxiosHeaders);
  });
});

describe("apiClient: the correlation id on a failed request (#5710 E2)", () => {
  it.each(METHODS)(
    "%s: an answer with x-request-id > the thrown error carries it as requestId, lowercase, and the kit draws it",
    async (_name, call) => {
      answerWith(500, { "X-Request-Id": ID.toUpperCase() });

      const thrown = await call().then(
        () => {
          throw new Error("the call did not fail");
        },
        (e: unknown) => e,
      );

      expect(thrown).toMatchObject({
        status: 500,
        message: "Not for this role",
        requestId: ID,
      });
      expect(describeError(thrown).requestId).toBe(ID);
    },
  );

  it("request() still throws an Error, with the server's status and words", async () => {
    answerWith(403, { "x-request-id": ID });

    const thrown = await apiClient.getProfile("t").catch((e: unknown) => e);

    expect(thrown).toBeInstanceOf(Error);
    expect(thrown).toMatchObject({ status: 403, message: "Not for this role" });
  });

  it("createBrandFromAffiliate keeps the server's field errors next to the id", async () => {
    answerWith(
      400,
      { "x-request-id": ID },
      { message: "Check the form", errors: { brand_name: ["Required"] } },
    );

    const thrown = await apiClient
      .createBrandFromAffiliate(form())
      .catch((e: unknown) => e);

    expect(thrown).toMatchObject({
      status: 400,
      message: "Check the form",
      errors: { brand_name: ["Required"] },
      requestId: ID,
    });
  });

  it.each(
    METHODS.flatMap(([name, call]) =>
      (
        [
          ["no x-request-id", {}],
          ["an x-request-id that is not a UUID", { "x-request-id": "a@b.co" }],
        ] as const
      ).map(
        ([label, headers]) =>
          [name, label, headers, call] as [
            string,
            string,
            Record<string, string>,
            () => Promise<unknown>,
          ],
      ),
    ),
  )(
    "%s: an answer with %s > no requestId at all",
    async (_name, _label, headers, call) => {
      answerWith(500, headers);

      const thrown = await call().catch((e: unknown) => e);

      expect(thrown).toMatchObject({ status: 500 });
      expect(thrown).not.toHaveProperty("requestId");
      expect(describeError(thrown).requestId).toBeNull();
    },
  );
});
