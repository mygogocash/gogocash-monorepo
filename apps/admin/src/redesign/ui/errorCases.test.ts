import axios from "axios";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  EmptyAnswerError,
  describeError,
  requestKey,
  serverWordsOf,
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
      "a 500 the filter wrote for an unhandled throw (it may have come after the commit)",
      clientAnswer(500, envelope(500, "Internal server error")),
      "noAnswer",
    ],
    [
      "a 500 the API wrote after a commit (policy-media-write.service.ts)",
      clientAnswer(
        500,
        envelope(500, "Media write committed without an owner result"),
      ),
      "noAnswer",
    ],
    [
      "a 503 the API wrote with a code no refusal-first list names",
      clientAnswer(503, {
        message: "Paused by a switch.",
        code: "FEATURE_OFF",
      }),
      "noAnswer",
    ],
    [
      "a 503 the API sends only before any write (Give rewards switched off)",
      clientAnswer(503, {
        message: "Giving rewards from a list is switched off.",
        code: "REWARD_BATCH_DISABLED",
      }),
      "server",
    ],
    [
      "the admin proxy's 503 before it calls the API",
      clientAnswer(503, {
        message: "This service is temporarily unavailable.",
        code: "ADMIN_UPSTREAM_MISSING",
      }),
      "server",
    ],
    [
      "a 409: the same request is still running",
      clientAnswer(
        409,
        envelope(
          409,
          "This media write is still running. Refresh in a moment to see the result.",
          {
            code: "IN_FLIGHT",
          },
        ),
      ),
      "noAnswer",
    ],
    [
      "a 409: the request key went out before with other details",
      clientAnswer(
        409,
        envelope(
          409,
          "request_key was already used for another media payload",
          { code: "REQUEST_KEY_REUSED" },
        ),
      ),
      "conflict",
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
    [
      "apiClient's 401 for a missing user (its message, no body)",
      apiClientError(401, "User not found"),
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
  it("a 5xx whose code says the server refused before writing > 'Not done. Nothing was saved.', its words and code", () => {
    const c = describeError(
      clientAnswer(503, {
        message: "Giving rewards from a list is switched off.",
        code: "REWARD_BATCH_DISABLED",
      }),
    );
    expect(c.kind).toBe("server");
    expect(c.title).toBe("Not done. Nothing was saved.");
    expect(c.detail).toBe("Giving rewards from a list is switched off.");
    expect(c.code).toBe("HTTP 503 · REWARD_BATCH_DISABLED");
    expect(c.needsDecision).toBe(true);
    expect(c.keepsRequestKey).toBe(true);
  });

  it("the filter's 500 on a write > it may have been saved, never 'Nothing was saved', and its stand-in words are not shown", () => {
    const c = describeError(
      clientAnswer(500, envelope(500, "Internal server error")),
    );
    expect(c.kind).toBe("noAnswer");
    expect(c.title).toBe("The server had a problem. It may have been saved.");
    expect(c.detail).toBe("Check whether it was saved before you try again.");
    expect(c.code).toBe("HTTP 500");
    expect(JSON.stringify(c)).not.toMatch(/nothing was saved/i);
    expect(c.needsDecision).toBe(true);
    expect(c.keepsRequestKey).toBe(true);
  });

  it("a 500 the API wrote after its commit > the server's words, then check before trying again: the screen never contradicts itself", () => {
    const c = describeError(
      clientAnswer(
        500,
        envelope(500, "Media write committed without an owner result"),
      ),
    );
    expect(c.title).toBe("The server had a problem. It may have been saved.");
    expect(c.detail).toBe(
      "Media write committed without an owner result. Check whether it was saved before you try again.",
    );
    expect(c.code).toBe("HTTP 500");
  });

  it("apiClient's 500 with the server's words > the same reading", () => {
    const c = describeError(
      apiClientError(
        500,
        "Media write outcome is uncertain because its durable command is missing; cleanup was refused",
      ),
    );
    expect(c.kind).toBe("noAnswer");
    expect(c.title).toBe("The server had a problem. It may have been saved.");
    expect(c.detail).toBe(
      "Media write outcome is uncertain because its durable command is missing; cleanup was refused. Check whether it was saved before you try again.",
    );
  });

  it("a 409 for the same request still running > still running, in the server's words, the key kept", () => {
    const c = describeError(
      clientAnswer(
        409,
        envelope(
          409,
          "This media write is still running. Refresh in a moment to see the result.",
          { code: "IN_FLIGHT" },
        ),
      ),
    );
    expect(c.kind).toBe("noAnswer");
    expect(c.title).toBe("It is still running.");
    expect(c.detail).toBe(
      "This media write is still running. Refresh in a moment to see the result.",
    );
    expect(c.code).toBe("HTTP 409 · IN_FLIGHT");
    expect(c.keepsRequestKey).toBe(true);
    expect(JSON.stringify(c)).not.toMatch(/someone changed it/i);
  });

  it("a 409 IN_FLIGHT with no words > still running, check first", () => {
    const c = describeError(clientAnswer(409, { code: "IN_FLIGHT" }));
    expect(c.title).toBe("It is still running.");
    expect(c.detail).toBe("Check whether it was saved before you try again.");
  });

  it.each([
    [
      "this request id still running",
      "This change is still running. Refresh in a moment to see the result.",
    ],
    [
      "another admin's run on the same record",
      "Another admin is already running this on the same record. Nothing was written. Refresh and check the result.",
    ],
  ])(
    "a money operation's 409 OPERATION_IN_PROGRESS (%s) > still running, its words, the key kept, never someone else's change",
    (_label, words) => {
      const c = describeError(
        clientAnswer(
          409,
          envelope(409, words, { code: "OPERATION_IN_PROGRESS" }),
        ),
      );
      expect(c.kind).toBe("noAnswer");
      expect(c.title).toBe("It is still running.");
      expect(c.detail).toBe(words);
      expect(c.code).toBe("HTTP 409 · OPERATION_IN_PROGRESS");
      expect(c.keepsRequestKey).toBe(true);
      expect(c.needsDecision).toBe(true);
      expect(JSON.stringify(c)).not.toMatch(/someone changed it/i);
    },
  );

  it("a money operation's 409 OPERATION_FAILED_EARLIER > the admin's own earlier try did not finish, in the server's words; a new key", () => {
    const words =
      "This attempt stopped before it finished, so it may have failed earlier or may already have been applied. Check the record, then preview it again.";
    const c = describeError(
      clientAnswer(
        409,
        envelope(409, words, { code: "OPERATION_FAILED_EARLIER" }),
      ),
    );
    expect(c.kind).toBe("conflict");
    expect(c.title).toBe("An earlier try of this change did not finish.");
    expect(c.detail).toBe(words);
    expect(c.keepsRequestKey).toBe(false);
    expect(JSON.stringify(c)).not.toMatch(/someone changed it/i);
    expect(
      describeError(clientAnswer(409, { code: "OPERATION_FAILED_EARLIER" }))
        .detail,
    ).toBe("Check the record, then start again.");
  });

  it("a 409 REQUEST_ALREADY_SAVED > it was saved, never someone else's change, and the key stays so it is not saved twice", () => {
    const words =
      "This media write was already saved, but its record could not be read back. Reload to see it.";
    const c = describeError(
      clientAnswer(
        409,
        envelope(409, words, { code: "REQUEST_ALREADY_SAVED" }),
      ),
    );
    expect(c.kind).toBe("noAnswer");
    expect(c.title).toBe("It was already saved.");
    expect(c.detail).toBe(words);
    expect(c.keepsRequestKey).toBe(true);
    // The same key only meets the same answer until the record reads back.
    expect(c.offersTryAgain).toBe(false);
    expect(JSON.stringify(c)).not.toMatch(/someone changed it/i);
    expect(
      describeError(clientAnswer(409, { code: "REQUEST_ALREADY_SAVED" }))
        .detail,
    ).toBe("Reload to see it before you send it again.");
  });

  it.each([
    [
      "a member merge's mergeId",
      "This mergeId is already bound to a different merge.",
      "REQUEST_KEY_REUSED",
    ],
    [
      "a money operation's request id",
      "This request id was already used for a different change. Nothing was written.",
      "IDEMPOTENCY_KEY_REUSED",
    ],
    [
      "a brand join's request id (#5710 round 3)",
      "This request id was already used for a different join, so nothing was joined.",
      "BRAND_JOIN_REQUEST_REUSED",
    ],
  ])(
    "%s sent before with other details > an earlier try, not someone else's change; a new key",
    (_label, words, code) => {
      const c = describeError(
        clientAnswer(409, envelope(409, words, { code })),
      );
      expect(c.kind).toBe("conflict");
      expect(c.title).toBe("Not done: an earlier try sent other details.");
      expect(c.code).toBe(`HTTP 409 · ${code}`);
      expect(c.keepsRequestKey).toBe(false);
    },
  );

  it("a 409 for a request key sent before with other details > an earlier try, not someone else's change; a new key", () => {
    const c = describeError(
      clientAnswer(
        409,
        envelope(
          409,
          "request_key was already used for another media payload",
          { code: "REQUEST_KEY_REUSED" },
        ),
      ),
    );
    expect(c.kind).toBe("conflict");
    expect(c.title).toBe("Not done: an earlier try sent other details.");
    expect(c.detail).toBe(
      "Reload to see whether that was saved, then send again.",
    );
    expect(c.code).toBe("HTTP 409 · REQUEST_KEY_REUSED");
    expect(c.keepsRequestKey).toBe(false);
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

  it.each([502, 504])(
    "a read that hit a %i the server wrote for a partner > it did not load, the server's words, never anything about saving",
    (status) => {
      const words = "Involve did not answer the report request.";
      for (const error of [
        clientAnswer(status, envelope(status, words)),
        clientAnswer(
          status,
          envelope(status, words, { code: "INVOLVE_UNAVAILABLE" }),
        ),
        apiClientError(status, words),
      ]) {
        const c = describeError(error, { op: "read" });
        expect(c.kind).toBe("server");
        expect(c.title).toBe("Could not load. The server had a problem.");
        expect(c.detail).toBe(words);
        expect(`${c.title} ${c.detail}`).not.toMatch(/saved/i);
      }
    },
  );

  it.each([502, 504])(
    "a write that hit a %i the server wrote > it may have been saved: the partner may have answered after all",
    (status) => {
      const c = describeError(
        clientAnswer(
          status,
          envelope(status, "Involve did not answer the report request."),
        ),
      );
      expect(c.kind).toBe("noAnswer");
      expect(c.title).toBe("The server had a problem. It may have been saved.");
      expect(c.keepsRequestKey).toBe(true);
    },
  );

  it("a read that hit a 504 with no API answer > no answer came back, never anything about saving", () => {
    const c = describeError(clientAnswer(504, "<html>Gateway Timeout</html>"), {
      op: "read",
    });
    expect(c.kind).toBe("noAnswer");
    expect(c.title).toBe("Could not load. No answer came back.");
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

  it.each([
    [
      "IN_FLIGHT",
      "This media write is still running. Refresh in a moment to see the result.",
    ],
    [
      "OPERATION_IN_PROGRESS",
      "Another admin is already running this on the same record. Nothing was written. Refresh and check the result.",
    ],
    [
      "REQUEST_ALREADY_SAVED",
      "This media write was already saved, but its record could not be read back. Reload to see it.",
    ],
  ])(
    "a read that hit a 409 %s > it could not load yet, and never mentions saving, even in the server's words (#5710 round 3)",
    (code, words) => {
      const c = describeError(
        clientAnswer(409, envelope(409, words, { code })),
        {
          op: "read",
        },
      );
      expect(c.kind).toBe("noAnswer");
      expect(c.title).toBe(
        "Could not load yet. The server is still working on it.",
      );
      expect(c.detail).toBeNull();
      expect(c.code).toBe(`HTTP 409 · ${code}`);
      expect(JSON.stringify([c.title, c.detail])).not.toMatch(/saved|saving/i);
      expect(JSON.stringify([c.title, c.detail])).not.toMatch(/still running/i);
    },
  );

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

  it("a 401 on a read > sign in again, with no draft to speak of", () => {
    const c = describeError(clientAnswer(401, envelope(401, "Unauthorized")), {
      op: "read",
    });
    expect(c.title).toBe("Your session ended.");
    expect(c.detail).toBe("Sign in again.");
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

  it("a read the server refused > no field, so no focus moves after a failed load", () => {
    const c = describeError(
      clientAnswer(
        400,
        envelope(
          400,
          "nickname must be shorter than or equal to 40 characters",
        ),
      ),
      { op: "read", fields },
    );
    expect(c.field).toBeNull();
    expect(c.title).toBe(
      "Could not load. The server did not accept the request.",
    );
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

describe("the support code", () => {
  it.each<[string, unknown]>([
    ["lower case", "rate_limited"],
    ["words", "Not a code"],
    ["markup", "<b>X</b>"],
    ["a leading digit", "1_CODE"],
    ["one letter", "X"],
    ["over 64 characters", `A${"B".repeat(64)}`],
    ["a number", 429],
  ])("a code that is %s > not shown, only the status", (_label, code) => {
    const c = describeError(
      clientAnswer(429, envelope(429, "Slow down", { code })),
    );
    expect(c.code).toBe("HTTP 429");
  });

  it("a code the API sends > shown beside the status", () => {
    expect(
      describeError(clientAnswer(409, envelope(409, "x", { code: "AB" }))).code,
    ).toBe("HTTP 409 · AB");
  });
});

describe("what needs a decision and what keeps the request key", () => {
  it.each<[unknown, boolean, boolean]>([
    [clientAnswer(400, ""), true, false],
    [clientAnswer(403, ""), true, false],
    [clientAnswer(404, ""), true, false],
    [clientAnswer(409, ""), true, false],
    [clientAnswer(409, envelope(409, "x", { code: "IN_FLIGHT" })), true, true],
    [
      clientAnswer(409, envelope(409, "x", { code: "REQUEST_KEY_REUSED" })),
      true,
      false,
    ],
    [clientAnswer(429, ""), false, true],
    [clientAnswer(500, envelope(500, "Internal server error")), true, true],
    [new EmptyAnswerError(), true, true],
    [clientAnswer(401, ""), true, true],
  ])("%#", (error, needsDecision, keepsRequestKey) => {
    const c = describeError(error);
    expect(c.needsDecision).toBe(needsDecision);
    expect(c.keepsRequestKey).toBe(keepsRequestKey);
  });

  const saved = (code: string) =>
    clientAnswer(409, envelope(409, "x", { code }));
  it.each<["write" | "read", string, boolean, unknown]>([
    ["write", "a validation", false, clientAnswer(400, "")],
    ["write", "a refusal", false, clientAnswer(403, "")],
    ["write", "a missing record", false, clientAnswer(404, "")],
    ["write", "a conflict", false, clientAnswer(409, "")],
    ["write", "a rate limit (it retries itself)", false, clientAnswer(429, "")],
    [
      "write",
      "a 5xx refused before writing",
      true,
      clientAnswer(
        503,
        envelope(503, "Off", { code: "REWARD_BATCH_DISABLED" }),
      ),
    ],
    [
      "write",
      "a 5xx that may have saved",
      true,
      clientAnswer(500, envelope(500, "Internal server error")),
    ],
    ["write", "no answer", true, new EmptyAnswerError()],
    ["write", "still running", true, saved("IN_FLIGHT")],
    ["write", "already saved", false, saved("REQUEST_ALREADY_SAVED")],
    ["read", "already saved", true, saved("REQUEST_ALREADY_SAVED")],
    ["write", "signed out", true, clientAnswer(401, "")],
  ])(
    "a %s that met %s > Try again offered: %s (#5710 round 3)",
    (op, _label, offersTryAgain, error) => {
      expect(describeError(error, { op }).offersTryAgain).toBe(offersTryAgain);
    },
  );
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

  it("the same request still running (409 IN_FLIGHT) > the retry reuses the key, so a second record is never made", () => {
    const first = requestKey("test:brand-create:in-flight");
    settleRequestKey(
      "test:brand-create:in-flight",
      clientAnswer(
        409,
        envelope(
          409,
          "This media write is still running. Refresh in a moment to see the result.",
          {
            code: "IN_FLIGHT",
          },
        ),
      ),
    );
    expect(requestKey("test:brand-create:in-flight")).toBe(first);
  });

  it("a money operation still running (409 OPERATION_IN_PROGRESS) > the retry reuses the key, so the operation never runs twice", () => {
    const first = requestKey("test:apply:running");
    settleRequestKey(
      "test:apply:running",
      clientAnswer(
        409,
        envelope(
          409,
          "This change is still running. Refresh in a moment to see the result.",
          { code: "OPERATION_IN_PROGRESS" },
        ),
      ),
    );
    expect(requestKey("test:apply:running")).toBe(first);
  });

  it("saved but not read back (409 REQUEST_ALREADY_SAVED) > the retry reuses the key, so it is never saved twice", () => {
    const first = requestKey("test:brand-create:saved");
    settleRequestKey(
      "test:brand-create:saved",
      clientAnswer(409, { code: "REQUEST_ALREADY_SAVED" }),
    );
    expect(requestKey("test:brand-create:saved")).toBe(first);
  });

  it("an earlier try with no answer, then a refusal made before writing > 'Not done this time', never 'Nothing was saved', and check first", () => {
    const scope = "test:give:refused-after-timeout";
    const refused = clientAnswer(
      503,
      envelope(503, "Giving rewards from a list is switched off.", {
        code: "REWARD_BATCH_DISABLED",
      }),
    );
    const first = requestKey(scope);
    // A first try refused before writing: nothing was saved.
    expect(describeError(refused, { scope }).title).toBe(
      "Not done. Nothing was saved.",
    );
    settleRequestKey(scope, new EmptyAnswerError());
    const c = describeError(refused, { scope });
    expect(c.kind).toBe("noAnswer");
    expect(c.title).toBe(
      "Not done this time. An earlier try may have been saved.",
    );
    expect(c.detail).toBe(
      "Giving rewards from a list is switched off. Check whether it was saved before you try again.",
    );
    expect(c.keepsRequestKey).toBe(true);
    expect(JSON.stringify(c)).not.toMatch(/nothing was saved/i);
    // The refusal keeps the key, and the earlier try is still unknown.
    settleRequestKey(scope, refused);
    expect(requestKey(scope)).toBe(first);
    expect(describeError(refused, { scope }).title).toBe(
      "Not done this time. An earlier try may have been saved.",
    );
    // Without the scope, or on a read, the words are the plain ones.
    expect(describeError(refused).title).toBe("Not done. Nothing was saved.");
    expect(describeError(refused, { scope, op: "read" }).title).toBe(
      "Could not load. The server had a problem.",
    );
    // A success settles it: the next request starts clean.
    settleRequestKey(scope);
    requestKey(scope);
    expect(describeError(refused, { scope }).title).toBe(
      "Not done. Nothing was saved.",
    );
  });

  it.each([
    [
      "a plain 409 (a name the earlier try took)",
      clientAnswer(409, envelope(409, "A brand with this name already exists")),
      "conflict",
      "A brand with this name already exists. Check whether it was saved before you try again.",
    ],
    [
      "a 409 with no words",
      clientAnswer(409, ""),
      "conflict",
      "Check whether it was saved before you try again.",
    ],
    [
      "a 404 (the earlier try removed it)",
      clientAnswer(404, envelope(404, "Offer not found")),
      "notFound",
      "Offer not found. Check whether it was saved before you try again.",
    ],
  ])(
    "an earlier try with no answer, then %s > the admin's own earlier try may have done it: never someone else's change (#5710 round 3)",
    (_label, error, kind, detail) => {
      const scope = `test:brand:${kind}:${String(detail).length}`;
      requestKey(scope);
      // A first try under the key: the plain words.
      const plain = describeError(error, { scope });
      expect(plain.title).not.toMatch(/earlier try/);
      settleRequestKey(scope, new Error("Request timed out."));
      const c = describeError(error, { scope });
      expect(c.kind).toBe(kind);
      expect(c.title).toBe(
        "Not done this time. An earlier try may have been saved.",
      );
      expect(c.detail).toBe(detail);
      expect(JSON.stringify(c)).not.toMatch(/someone changed it/i);
      expect(JSON.stringify(c)).not.toMatch(/moved or removed/i);
      // Without the scope, or on a read, the words are the plain ones.
      expect(describeError(error).title).toBe(plain.title);
      expect(describeError(error, { scope, op: "read" }).title).not.toMatch(
        /earlier try/,
      );
    },
  );

  it("an earlier try with no answer, then a 409 that names the key reused > its own words stay (they already name the earlier try)", () => {
    const scope = "test:brand:key-reused";
    requestKey(scope);
    settleRequestKey(scope, new Error("Request timed out."));
    const c = describeError(
      clientAnswer(
        409,
        envelope(
          409,
          "request_key was already used for another media payload",
          {
            code: "REQUEST_KEY_REUSED",
          },
        ),
      ),
      { scope },
    );
    expect(c.title).toBe("Not done: an earlier try sent other details.");
  });

  it("a rate limit under a kept key > the earlier try is not taken to have saved: the server never acted on it", () => {
    const scope = "test:give:rate-limited";
    const refused = clientAnswer(
      503,
      envelope(503, "Giving rewards from a list is switched off.", {
        code: "REWARD_BATCH_DISABLED",
      }),
    );
    requestKey(scope);
    settleRequestKey(scope, clientAnswer(429, envelope(429, "Slow down")));
    expect(describeError(refused, { scope }).title).toBe(
      "Not done. Nothing was saved.",
    );
  });

  it("at most 200 scopes > the oldest is forgotten first, the newest kept", () => {
    const scopes = Array.from({ length: 200 }, (_, i) => `test:cap:${i}`);
    const keys = scopes.map((scope) => requestKey(scope));
    // All 200 fit: every earlier test's scope has been pushed out.
    expect(requestKey("test:cap:0")).toBe(keys[0]);
    requestKey("test:cap:200");
    expect(requestKey("test:cap:199")).toBe(keys[199]);
    expect(requestKey("test:cap:0")).not.toBe(keys[0]);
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

describe("the correlation id (#5710 E2)", () => {
  const ID = "3f2b8c1e-9d4a-4e6b-8a7c-1d2e3f4a5b6c";

  it("the admin client's rejection > the id from its x-request-id header, in any case", () => {
    expect(
      describeError(
        clientAnswer(500, envelope(500, "Internal server error"), {
          "X-Request-Id": ID.toUpperCase(),
        }),
      ).requestId,
    ).toBe(ID);
  });

  it("a raw axios error > the id from its response headers", async () => {
    const error = await axiosAnswer(409, envelope(409, "Changed"), {
      "x-request-id": ID,
    });
    expect(describeError(error).requestId).toBe(ID);
  });

  it("apiClient's Error > the id it carries", () => {
    expect(
      describeError(apiClientError(403, "Not for this role", { requestId: ID }))
        .requestId,
    ).toBe(ID);
  });

  it("the id rides with every case that has an answer", () => {
    for (const status of [400, 401, 403, 404, 409, 429, 500, 502]) {
      const shown = describeError(
        clientAnswer(status, envelope(status, "x"), { "x-request-id": ID }),
      );
      expect([status, shown.requestId]).toEqual([status, ID]);
    }
  });

  it.each<[string, unknown]>([
    ["free text", "hello-world"],
    ["markup", "<img src=x onerror=alert(1)>"],
    ["an email address", "somchai.jaidee@example.com"],
    ["a phone number", "+66812345678"],
    ["one character too many", `${ID}0`],
    ["two ids joined", `${ID}, ${ID}`],
    ["a number", 42],
  ])(
    "an x-request-id that is %s > no id, so nothing odd is drawn",
    (_label, value) => {
      expect(
        describeError(
          clientAnswer(500, envelope(500, "x"), {
            "x-request-id": value as string,
          }),
        ).requestId,
      ).toBeNull();
      expect(
        describeError(apiClientError(500, "x", { requestId: value })).requestId,
      ).toBeNull();
    },
  );

  it("an empty 200 > the id the API sent with it, so 'It may have been saved' has a Ref (review round 1, L2)", async () => {
    // The 200 as the admin client resolves it: the response, AxiosHeaders included.
    const ok = await axios
      .create({
        adapter: "fetch",
        env: {
          fetch: async () =>
            new Response("", {
              status: 200,
              headers: { "X-Request-Id": ID.toUpperCase() },
            }),
        },
      })
      .get("https://api.example.test/admin/offer/o1");

    const shown = describeError(new EmptyAnswerError(ok));

    expect(shown.kind).toBe("noAnswer");
    expect(shown.requestId).toBe(ID);
    expect(
      describeError(new EmptyAnswerError({ headers: { "x-request-id": ID } }))
        .requestId,
    ).toBe(ID);
  });

  it.each<[string, EmptyAnswerError]>([
    ["no response given", new EmptyAnswerError()],
    ["a response with no header", new EmptyAnswerError({ headers: {} })],
    [
      "a header that is not a UUID",
      new EmptyAnswerError({ headers: { "x-request-id": "a@b.co" } }),
    ],
  ])("an empty 200 with %s > no id", (_label, error) => {
    expect(describeError(error).requestId).toBeNull();
    expect(describeError(error).kind).toBe("noAnswer");
  });

  it("no answer, offline, or an answer with no header > no id", () => {
    expect(describeError(new Error("Network Error")).requestId).toBeNull();
    expect(
      describeError(new Error("Network Error"), { online: false }).requestId,
    ).toBeNull();
    expect(
      describeError(clientAnswer(500, envelope(500, "x"))).requestId,
    ).toBeNull();
  });
});

describe("serverWordsOf (#5710 E7)", () => {
  it("returns the words the server sent, even where the kit draws none (a 429)", () => {
    expect(
      serverWordsOf(clientAnswer(429, envelope(429, "50 reports were sent."))),
    ).toBe("50 reports were sent.");
    expect(
      describeError(clientAnswer(429, envelope(429, "50 reports were sent.")))
        .detail,
    ).toBeNull();
  });

  it("returns null when the server sent no words, or only the client's own line", () => {
    expect(serverWordsOf(new Error("Network Error"))).toBeNull();
    expect(serverWordsOf("nope")).toBeNull();
    expect(serverWordsOf(undefined)).toBeNull();
    expect(
      serverWordsOf(clientAnswer(503, "<html>Bad gateway</html>")),
    ).toBeNull();
  });
});
