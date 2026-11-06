import axios from "axios";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  EmptyAnswerError,
  describeError,
  requestKey,
  settleRequestKey,
  type ErrorCaseKind,
} from "./errorCases";

/**
 * The error kit's model (#5710 E1): one case per row of the card's table, read
 * from every shape a redesign page meets. The admin client rejects with the
 * response itself (`status` and `data` on top), a raw axios error carries it
 * on `response`, and `apiClient` throws an Error with `status` on top and the
 * server's words as its message.
 */

/** What axios itself rejects with, from a stubbed fetch: axios's own error. */
async function axiosAnswer(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<unknown> {
  const json = typeof body !== "string";
  const raw = axios.create({
    adapter: "fetch",
    env: {
      fetch: async () =>
        new Response(json ? JSON.stringify(body) : body, {
          status,
          headers: {
            "content-type": json ? "application/json" : "text/html",
            ...headers,
          },
        }),
    },
  });
  return raw.post("https://api.example.test/admin/offer/o1").then(
    () => {
      throw new Error(`axios accepted a ${status}`);
    },
    (error: unknown) => error,
  );
}

/** The admin client's rejection: the response itself (`lib/axios/client.ts`). */
function clientAnswer(
  status: number,
  data: unknown,
  headers: Record<string, string> = {},
) {
  return { status, data, headers, statusText: "Error", config: {} };
}

/** `apiClient`'s throw (`lib/api.ts`): an Error, status on top, the server's words as message. */
function apiClientError(status: number, message: string, extra = {}) {
  return Object.assign(new Error(message), { status, ...extra });
}

const envelope = (statusCode: number, message: string, extra = {}) => ({
  statusCode,
  message,
  ...extra,
  timestamp: "2026-11-07T03:00:00.000Z",
  path: "/admin/offer/o1",
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("describeError: one case per row of the table", () => {
  it.each<[string, unknown, ErrorCaseKind]>([
    [
      "a 400",
      clientAnswer(400, envelope(400, "name should not be empty")),
      "validation",
    ],
    ["a 422", clientAnswer(422, envelope(422, "Too long")), "validation"],
    [
      "a 403",
      clientAnswer(403, envelope(403, "Only Super Admins.")),
      "refused",
    ],
    ["a 404", clientAnswer(404, envelope(404, "Offer not found")), "notFound"],
    ["a 410", clientAnswer(410, envelope(410, "Gone")), "notFound"],
    [
      "a 409",
      clientAnswer(409, envelope(409, "Changed since you opened it")),
      "conflict",
    ],
    ["a 412", clientAnswer(412, envelope(412, "Version moved on")), "conflict"],
    [
      "a 429",
      clientAnswer(429, envelope(429, "Slow down", { code: "RATE_LIMITED" })),
      "rateLimited",
    ],
    [
      "a 500 from the API",
      clientAnswer(500, envelope(500, "Internal server error")),
      "server",
    ],
    [
      "a 503 the API wrote",
      clientAnswer(503, {
        message: "Paused by a switch.",
        code: "FEATURE_OFF",
      }),
      "server",
    ],
    ["a 502", clientAnswer(502, "<html>Bad gateway</html>"), "noAnswer"],
    ["a 504", clientAnswer(504, envelope(504, "Gateway timeout")), "noAnswer"],
    [
      "a 503 from the edge",
      clientAnswer(503, "<html>Unavailable</html>"),
      "noAnswer",
    ],
    ["a 500 with no envelope", clientAnswer(500, ""), "noAnswer"],
    ["a 408", clientAnswer(408, ""), "noAnswer"],
    [
      "the client's timeout",
      new Error(
        "Request timed out. The server may still be processing the upload — try again or check API connectivity.",
      ),
      "noAnswer",
    ],
    [
      "the client's no connection",
      new Error(
        "Couldn't reach the server. Check your connection and try again.",
      ),
      "noAnswer",
    ],
    [
      "apiClient's no response",
      apiClientError(
        0,
        "Couldn't reach the server. Check your connection and try again.",
      ),
      "noAnswer",
    ],
    ["an empty 200", new EmptyAnswerError(), "noAnswer"],
    [
      "a 401",
      clientAnswer(401, envelope(401, "Unauthorized")),
      "sessionExpired",
    ],
    [
      "a 401 for a missing user",
      clientAnswer(401, envelope(401, "User not found")),
      "notFound",
    ],
  ])("%s > %s", (_label, error, kind) => {
    expect(describeError(error).kind).toBe(kind);
  });

  it("no answer while the browser is offline > offline, not no answer", () => {
    const error = new Error(
      "Couldn't reach the server. Check your connection and try again.",
    );
    expect(describeError(error, { online: false }).kind).toBe("offline");
    expect(describeError(error, { online: true }).kind).toBe("noAnswer");
    vi.stubGlobal("navigator", { onLine: false });
    expect(describeError(error).kind).toBe("offline");
    vi.stubGlobal("navigator", { onLine: true });
    expect(describeError(error).kind).toBe("noAnswer");
  });

  it("an HTTP answer while offline > the answer's own case: the server did answer", () => {
    expect(
      describeError(clientAnswer(409, envelope(409, "Changed")), {
        online: false,
      }).kind,
    ).toBe("conflict");
  });

  it("reads raw axios errors by their response, never by axios's own message", async () => {
    const conflict = await axiosAnswer(
      409,
      envelope(409, "Someone saved first."),
    );
    const c = describeError(conflict);
    expect(c.kind).toBe("conflict");
    expect(c.detail).toBe("Someone saved first.");
    expect(JSON.stringify(c)).not.toContain("Request failed with status code");

    const bare = await axiosAnswer(500, "");
    const b = describeError(bare);
    expect(b.kind).toBe("noAnswer");
    expect(JSON.stringify(b)).not.toContain("Request failed with status code");
  });
});

describe("describeError: the words the admin reads", () => {
  it("a server 5xx on a write > 'Not done. Nothing was saved.' with the code underneath", () => {
    const c = describeError(
      clientAnswer(500, envelope(500, "Internal server error")),
    );
    expect(c.title).toBe("Not done. Nothing was saved.");
    // "Internal server error" is the filter's stand-in, not words for the admin.
    expect(c.detail).toBeNull();
    expect(c.code).toBe("HTTP 500");
    expect(c.needsDecision).toBe(true);
  });

  it("a server 5xx the API explained > its words under the title, its code beside the status", () => {
    const c = describeError(
      clientAnswer(503, { message: "Merges are paused.", code: "FEATURE_OFF" }),
    );
    expect(c.title).toBe("Not done. Nothing was saved.");
    expect(c.detail).toBe("Merges are paused.");
    expect(c.code).toBe("HTTP 503 · FEATURE_OFF");
  });

  it("a read that hit a 5xx > says it did not load, never that nothing was saved", () => {
    const c = describeError(
      clientAnswer(500, envelope(500, "Internal server error")),
      {
        op: "read",
      },
    );
    expect(c.title).toBe("Could not load. The server had a problem.");
    expect(c.title).not.toContain("saved");
  });

  it("no answer on a write > 'It may have been saved.' and the request key is kept", () => {
    const c = describeError(new EmptyAnswerError());
    expect(c.title).toBe("No answer came back. It may have been saved.");
    expect(c.detail).toBe("Check whether it was saved before you try again.");
    expect(c.keepsRequestKey).toBe(true);
    expect(c.needsDecision).toBe(true);
    expect(c.code).toBe("No answer · empty reply");
  });

  it("no answer on a read > never mentions saving", () => {
    const c = describeError(new Error("Request timed out."), { op: "read" });
    expect(c.title).toBe("Could not load. No answer came back.");
    expect(c.code).toBe("No answer · timed out");
  });

  it("a timeout from raw axios > timed out, by its code", () => {
    const timeout = Object.assign(new Error("ignored"), {
      code: "ECONNABORTED",
    });
    expect(describeError(timeout).code).toBe("No answer · timed out");
  });

  it("a refusal > the server's own words, and nothing to decide again", () => {
    const c = describeError(
      clientAnswer(403, envelope(403, "Only Super Admins can do that.")),
    );
    expect(c.title).toBe("Only Super Admins can do that.");
    expect(c.detail).toBeNull();
    expect(c.code).toBe("HTTP 403");
  });

  it("a refusal with no words > the plain no-permission line, never axios's English", async () => {
    const c = describeError(await axiosAnswer(403, ""));
    expect(c.title).toBe(
      "You don't have permission to do that. Ask an administrator if you need access.",
    );
  });

  it("a 404 > moved or removed, with the server's words under it", () => {
    const c = describeError(
      clientAnswer(404, envelope(404, "Offer not found")),
    );
    expect(c.title).toBe("It was moved or removed.");
    expect(c.detail).toBe("Offer not found");
  });

  it("a 409 > someone changed it, reload then decide", () => {
    const c = describeError(clientAnswer(409, { message: "" }));
    expect(c.title).toBe("Someone changed it since you opened it.");
    expect(c.detail).toBe("Reload to see the change, then decide.");
  });

  it("a 401 > sign in again, the draft is kept", () => {
    const c = describeError(clientAnswer(401, envelope(401, "Unauthorized")));
    expect(c.title).toBe("Your session ended.");
    expect(c.detail).toBe("Sign in again. Your draft stays on this page.");
    expect(c.keepsRequestKey).toBe(true);
  });

  it("offline > it tries again when the connection is back", () => {
    const c = describeError(new Error("x"), { online: false });
    expect(c.title).toBe("You are offline.");
    expect(c.code).toBe("Offline");
    expect(c.needsDecision).toBe(false);
  });

  it("apiClient's own fallback is not the server's words", () => {
    // apiClient fills an empty body with friendlyStatusMessage(status).
    const c = describeError(
      apiClientError(
        500,
        "Something went wrong. Please try again, or contact an administrator if it continues.",
      ),
    );
    expect(c.kind).toBe("noAnswer");
    expect(JSON.stringify(c)).not.toMatch(/something went wrong/i);
  });

  it("every case reads in plain words: no generic line, no axios English, no raw status alone", async () => {
    const errors: unknown[] = [
      clientAnswer(400, ""),
      clientAnswer(403, ""),
      clientAnswer(404, ""),
      clientAnswer(409, ""),
      clientAnswer(429, ""),
      clientAnswer(500, envelope(500, "Internal server error")),
      new EmptyAnswerError(),
      clientAnswer(401, ""),
      await axiosAnswer(400, ""),
      await axiosAnswer(500, envelope(500, "Internal server error")),
    ];
    for (const error of errors) {
      for (const op of ["write", "read"] as const) {
        const c = describeError(error, { op });
        const words = `${c.title} ${c.detail ?? ""}`;
        expect(words).not.toMatch(/something went wrong/i);
        expect(words).not.toMatch(
          /request failed with status code|network error/i,
        );
        expect(c.title).toMatch(/^[A-Z].*\.$/);
        expect(c.code.length).toBeGreaterThan(0);
      }
    }
  });
});

describe("describeError: validation names the field", () => {
  const fields = { nickname: "Nickname", "payout.account": "Bank account" };

  it("the server's words name a field the page has > that field, in the title", () => {
    const c = describeError(
      clientAnswer(
        400,
        envelope(
          400,
          "nickname must be shorter than or equal to 40 characters",
        ),
      ),
      { fields },
    );
    expect(c.field).toBe("nickname");
    expect(c.title).toBe("Not done: Nickname needs a fix.");
    expect(c.detail).toBe(
      "nickname must be shorter than or equal to 40 characters",
    );
  });

  it("the second of several messages names the field > still found", () => {
    const c = describeError(
      clientAnswer(400, {
        statusCode: 400,
        message: [
          "property extra should not exist",
          "payout.account must be a string",
        ],
      }),
      { fields },
    );
    expect(c.field).toBe("payout.account");
    expect(c.title).toBe("Not done: Bank account needs a fix.");
    expect(c.detail).toBe(
      "property extra should not exist, payout.account must be a string",
    );
  });

  it("apiClient's field errors > the first field the page has", () => {
    const c = describeError(
      apiClientError(400, "Validation failed", {
        errors: { nickname: ["Too long"] },
      }),
      { fields },
    );
    expect(c.field).toBe("nickname");
  });

  it("no field the page has > no field, and the title says the server did not accept it", () => {
    const c = describeError(
      clientAnswer(400, envelope(400, "email must be an email")),
      {
        fields,
      },
    );
    expect(c.field).toBeNull();
    expect(c.title).toBe("Not done: the server did not accept what was sent.");
    expect(c.detail).toBe("email must be an email");
  });

  it("a field named only as a prefix of a longer word > not taken for that field", () => {
    const c = describeError(
      clientAnswer(400, envelope(400, "nicknames must be unique")),
      {
        fields,
      },
    );
    expect(c.field).toBeNull();
  });
});

describe("describeError: rate limited counts down from the server's wait", () => {
  it("Retry-After in seconds from the header", async () => {
    const c = describeError(
      await axiosAnswer(429, envelope(429, "Slow"), { "retry-after": "12" }),
    );
    expect(c.retryAfterSeconds).toBe(12);
    expect(c.needsDecision).toBe(false);
    expect(c.keepsRequestKey).toBe(true);
  });

  it("retry_after_seconds in the body when there is no header", () => {
    const c = describeError(
      clientAnswer(
        429,
        envelope(429, "Slow", { code: "RATE_LIMITED", retry_after_seconds: 7 }),
      ),
    );
    expect(c.retryAfterSeconds).toBe(7);
    expect(c.code).toBe("HTTP 429 · RATE_LIMITED");
  });

  it("Retry-After as an HTTP date > the seconds left until it", () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-07T03:00:00Z"));
    const c = describeError(
      clientAnswer(429, "", { "retry-after": "Sat, 07 Nov 2026 03:00:20 GMT" }),
    );
    expect(c.retryAfterSeconds).toBe(20);
  });

  it("no wait given, or one out of range > 30 seconds, never 0 and never more than 5 minutes", () => {
    expect(describeError(clientAnswer(429, "")).retryAfterSeconds).toBe(30);
    expect(
      describeError(clientAnswer(429, "", { "retry-after": "0" }))
        .retryAfterSeconds,
    ).toBe(1);
    expect(
      describeError(clientAnswer(429, "", { "retry-after": "99999" }))
        .retryAfterSeconds,
    ).toBe(300);
    expect(
      describeError(clientAnswer(429, "", { "retry-after": "soon" }))
        .retryAfterSeconds,
    ).toBe(30);
  });

  it("a plain headers object > the header found in any case", () => {
    expect(
      describeError(clientAnswer(429, "", { "Retry-After": "4" }))
        .retryAfterSeconds,
    ).toBe(4);
  });

  it("an axios headers object with get() > read through it", () => {
    const headers = {
      get: (name: string) => (name === "retry-after" ? "9" : undefined),
    };
    expect(
      describeError({ status: 429, data: "", headers }).retryAfterSeconds,
    ).toBe(9);
  });
});

describe("what needs a decision and what keeps the request key", () => {
  it.each<[unknown, boolean, boolean]>([
    [clientAnswer(400, ""), true, false],
    [clientAnswer(403, ""), true, false],
    [clientAnswer(404, ""), true, false],
    [clientAnswer(409, ""), true, false],
    [clientAnswer(429, ""), false, true],
    [clientAnswer(500, envelope(500, "Internal server error")), true, true],
    [new EmptyAnswerError(), true, true],
    [clientAnswer(401, ""), true, true],
  ])("%#", (error, needsDecision, keepsRequestKey) => {
    const c = describeError(error);
    expect(c.needsDecision).toBe(needsDecision);
    expect(c.keepsRequestKey).toBe(keepsRequestKey);
  });
});

describe("requestKey: one key per action until the server's answer settles it", () => {
  it("the same scope > the same key on every send until it is settled", () => {
    const first = requestKey("test:merge:a");
    expect(requestKey("test:merge:a")).toBe(first);
    expect(requestKey("test:merge:b")).not.toBe(first);
  });

  it("a success > the next send gets a new key", () => {
    const first = requestKey("test:save:ok");
    settleRequestKey("test:save:ok");
    expect(requestKey("test:save:ok")).not.toBe(first);
  });

  it("no answer > the retry reuses the key, so the server can tell it is the same request", () => {
    const first = requestKey("test:save:timeout");
    settleRequestKey("test:save:timeout", new EmptyAnswerError());
    expect(requestKey("test:save:timeout")).toBe(first);
    settleRequestKey(
      "test:save:timeout",
      clientAnswer(500, envelope(500, "Internal server error")),
    );
    expect(requestKey("test:save:timeout")).toBe(first);
  });

  it("a validation refusal > a new key: the fixed draft is a different request", () => {
    const first = requestKey("test:save:400");
    settleRequestKey(
      "test:save:400",
      clientAnswer(400, envelope(400, "name should not be empty")),
    );
    expect(requestKey("test:save:400")).not.toBe(first);
  });
});
