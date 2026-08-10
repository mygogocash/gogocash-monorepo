import { describe, expect, it } from "vitest";

import { AdminApiError } from "@admin/api/client";
import {
  WriteNotSentError,
  describeWriteFailure,
} from "@admin/mutations/describeWriteFailure";

describe("describeWriteFailure", () => {
  it("says NOTHING CHANGED when the server refused", () => {
    // The client used to throw "Request failed (403)." for everything, which on
    // a money screen is the least useful thing it could say.
    for (const status of [400, 401, 403, 404, 409, 422]) {
      const failure = describeWriteFailure(
        new AdminApiError(status, "Request failed."),
        "money-path",
      );
      expect(failure.certainty, String(status)).toBe("did-not-happen");
      expect(failure.message, String(status)).toMatch(/nothing was changed/i);
      // No retry warning: there is nothing to double-apply.
      expect(failure.retryWarning, String(status)).toBeUndefined();
    }
  });

  it("says UNKNOWN for a server error or a dropped connection", () => {
    // The request may have been applied before the connection died. "Failed"
    // would be a claim nobody can support.
    for (const error of [
      new AdminApiError(500, "x"),
      new AdminApiError(503, "x"),
      new AdminApiError(0, "x"),
      new Error("Network request failed"),
    ]) {
      const failure = describeWriteFailure(error, "money-path");
      expect(failure.certainty).toBe("unknown");
      expect(failure.message).toMatch(/may or may not have been applied/i);
    }
  });

  it("warns about double-applying ONLY on the money path", () => {
    const money = describeWriteFailure(
      new AdminApiError(503, "x"),
      "money-path",
    );
    expect(money.retryWarning).toMatch(/could apply it twice/i);

    // A banner saved twice is a banner. A cashback approved twice is money.
    const catalog = describeWriteFailure(
      new AdminApiError(503, "x"),
      "catalog",
    );
    expect(catalog.certainty).toBe("unknown");
    expect(catalog.retryWarning).toBeUndefined();
  });

  it("distinguishes 403 from 401 — they need different actions", () => {
    expect(
      describeWriteFailure(new AdminApiError(403, "x"), "catalog").message,
    ).toMatch(/role cannot/i);
    expect(
      describeWriteFailure(new AdminApiError(401, "x"), "catalog").message,
    ).toMatch(/sign in again/i);
  });

  it("maps the server write switch to the existing did-not-happen refusal", () => {
    const failure = describeWriteFailure(
      new AdminApiError(
        403,
        "Native admin writes are disabled.",
        "ADMIN_NATIVE_WRITES_DISABLED",
      ),
      "money-path",
    );

    expect(failure).toEqual({
      certainty: "did-not-happen",
      message:
        "Writing is switched off for native admin clients. Nothing was changed.",
    });
  });

  it("tells a 409 to reload first", () => {
    // Retrying a conflict without reloading just overwrites whatever the other
    // admin did.
    expect(
      describeWriteFailure(new AdminApiError(409, "x"), "catalog").message,
    ).toMatch(/reload/i);
  });

  it("classifies local durable-command preflight as definitely not sent", () => {
    expect(
      describeWriteFailure(
        new WriteNotSentError(
          "Secure storage unavailable. No request was sent.",
        ),
        "money-path",
      ),
    ).toEqual({
      certainty: "did-not-happen",
      message: "Secure storage unavailable. No request was sent.",
    });
  });

  it("classifies an admin identity switch before send as did-not-happen", () => {
    expect(
      describeWriteFailure(
        new AdminApiError(
          409,
          "identity changed",
          "ADMIN_SESSION_IDENTITY_CHANGED",
        ),
        "money-path",
      ),
    ).toMatchObject({ certainty: "did-not-happen" });
  });
});
