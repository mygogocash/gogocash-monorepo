// @vitest-environment happy-dom
/**
 * The palette's lookup through the real shared client (#5796, slice 2b), with
 * a stub adapter in place of the network. The request is what leaves the
 * browser, and a failure is what the error kit really receives: a response
 * with real `AxiosHeaders`, never a plain object (the lesson of #5792).
 */
import axios, {
  AxiosError,
  AxiosHeaders,
  type AxiosAdapter,
  type InternalAxiosRequestConfig,
} from "axios";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { AdminV2LookupResponse } from "@gogocash/contracts";

import { lookupMembersAndRecords } from "@/lib/api/adminV2SharedApi";
import client from "@/lib/axios/client";
import { describeError, EmptyAnswerError } from "@/redesign/ui/errorCases";
import { isRefusal, refusalWords } from "@/redesign/ui/refusal";

const real = client.defaults.adapter;
const REQUEST_ID = "3f2b8c1e-9d4a-4e6b-8a7c-1d2e3f4a5b6c";
const ANSWER: AdminV2LookupResponse = {
  members: [],
  membersMore: false,
  records: [],
  recordsMore: false,
  orderNumbersUnavailable: false,
};

let seen: InternalAxiosRequestConfig[];

type Answer = {
  status: number;
  data: unknown;
  headers?: Record<string, string>;
};

/** An adapter that answers as the server would, failing as axios fails. */
function answerWith(
  make: (config: InternalAxiosRequestConfig) => Answer,
): AxiosAdapter {
  return async (config) => {
    seen.push(config);
    const { status, data, headers } = make(config);
    const response = {
      data,
      status,
      statusText: "",
      headers: new AxiosHeaders(headers),
      config,
      request: {},
    };
    if (status >= 200 && status < 300) return response;
    throw new AxiosError(
      `Request failed with status code ${status}`,
      status < 500 ? AxiosError.ERR_BAD_REQUEST : AxiosError.ERR_BAD_RESPONSE,
      config,
      response.request,
      response,
    );
  };
}

beforeEach(() => {
  seen = [];
});

afterEach(() => {
  client.defaults.adapter = real;
});

async function failure(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error("the lookup was expected to fail");
    },
    (error: unknown) => error,
  );
}

describe("the lookup through the real client", () => {
  it("sends what was typed in the body of a POST and nowhere in the address or a header", async () => {
    client.defaults.adapter = answerWith(() => ({
      status: 200,
      data: ANSWER,
    }));
    const typed = "plant.person@leak.test";
    await expect(lookupMembersAndRecords(typed)).resolves.toEqual(ANSWER);
    expect(seen).toHaveLength(1);
    const [config] = seen;
    expect(config.method).toBe("post");
    expect(config.url).toBe("/admin/lookup");
    expect(JSON.parse(String(config.data))).toEqual({ q: typed });
    expect(config.params).toBeUndefined();
    const address = axios.getUri(config);
    expect(address).toMatch(/\/admin\/lookup$/);
    expect(address).not.toMatch(/[?#]/);
    expect(address.toLowerCase()).not.toContain("plant");
    expect(JSON.stringify(config.headers).toLowerCase()).not.toContain("plant");
  });

  it("hands the error kit a real 429 with its Retry-After, so the wait counts down from the server's number", async () => {
    client.defaults.adapter = answerWith(() => ({
      status: 429,
      data: { statusCode: 429, message: "Too many lookups" },
      headers: { "retry-after": "7" },
    }));
    const error = await failure(lookupMembersAndRecords("somchai"));
    const shown = describeError(error, { op: "read" });
    expect(shown.kind).toBe("rateLimited");
    expect(shown.retryAfterSeconds).toBe(7);
  });

  it("hands the error kit a real 403 as a refusal in the server's own words", async () => {
    client.defaults.adapter = answerWith(() => ({
      status: 403,
      data: { statusCode: 403, message: "Your role cannot look members up" },
    }));
    const error = await failure(lookupMembersAndRecords("somchai"));
    expect(isRefusal(error)).toBe(true);
    expect(refusalWords(error)).toBe("Your role cannot look members up");
  });

  it("hands the error kit a real 500 with the server's words, the support code and the request id", async () => {
    client.defaults.adapter = answerWith(() => ({
      status: 500,
      data: { statusCode: 500, message: "Lookup backend unavailable" },
      headers: { "x-request-id": REQUEST_ID },
    }));
    const error = await failure(lookupMembersAndRecords("somchai"));
    expect(describeError(error, { op: "read" })).toMatchObject({
      kind: "server",
      title: "Could not load. The server had a problem.",
      detail: "Lookup backend unavailable",
      code: "HTTP 500",
      requestId: REQUEST_ID,
    });
  });

  it("reads a 200 with no lists as an empty answer that keeps its request id", async () => {
    client.defaults.adapter = answerWith(() => ({
      status: 200,
      data: {},
      headers: { "x-request-id": REQUEST_ID },
    }));
    const error = await failure(lookupMembersAndRecords("somchai"));
    expect(error).toBeInstanceOf(EmptyAnswerError);
    expect((error as EmptyAnswerError).requestId).toBe(REQUEST_ID);
    expect(describeError(error, { op: "read" }).kind).toBe("noAnswer");
  });

  it("turns a cancel into the generic network error, which is why a caller judges a cancel by its own signal", async () => {
    // axios's own cancel error, as its xhr adapter builds it: no response, a request.
    client.defaults.adapter = async (config) => {
      throw new axios.CanceledError(undefined, config, {} as XMLHttpRequest);
    };
    const controller = new AbortController();
    const error = await failure(
      lookupMembersAndRecords("somchai", { signal: controller.signal }),
    );
    expect(axios.isCancel(error)).toBe(false);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe(
      "Couldn't reach the server. Check your connection and try again.",
    );
  });
});
