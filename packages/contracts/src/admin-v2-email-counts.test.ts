import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  ADMIN_V2_EMAIL_COUNT_CHANNELS,
  ADMIN_V2_EMAIL_SKIP_CHANNELS,
  ADMIN_V2_EMAIL_SKIP_REASONS,
} from "./admin-v2-email-counts.ts";

/**
 * #5813: the skip reasons are a closed list. The API's skip counter writes only
 * these (so no free text and no member data can reach a counter document),
 * and the admin words each one. Both sides import this list, and each pins
 * that it covers it.
 */
describe("email skip reasons (#5813)", () => {
  it("is the closed list, in the order the page draws it", () => {
    assert.deepEqual(
      [...ADMIN_V2_EMAIL_SKIP_REASONS],
      [
        "opted_out",
        "no_verified_email",
        "unknown_user",
        "undeliverable",
        "duplicate",
        "not_in_rollout",
        "no_line_account",
        "channel_off",
        "not_configured",
      ],
    );
  });

  it("is plain lower snake_case and unique: each is stored as a field value and keys a drawn word", () => {
    assert.equal(
      new Set(ADMIN_V2_EMAIL_SKIP_REASONS).size,
      ADMIN_V2_EMAIL_SKIP_REASONS.length,
    );
    for (const reason of ADMIN_V2_EMAIL_SKIP_REASONS) {
      assert.match(reason, /^[a-z]+(_[a-z]+)*$/);
      assert.ok(reason.length <= 32, `${reason} is too long`);
    }
  });
});

describe("email skip channels (#5813)", () => {
  it("are the channels a send goes out on, and never the Activity row", () => {
    assert.deepEqual(
      [...ADMIN_V2_EMAIL_SKIP_CHANNELS],
      ["email", "push", "line"],
    );
    for (const channel of ADMIN_V2_EMAIL_SKIP_CHANNELS) {
      assert.ok(
        (ADMIN_V2_EMAIL_COUNT_CHANNELS as readonly string[]).includes(channel),
      );
    }
    assert.ok(
      !(ADMIN_V2_EMAIL_SKIP_CHANNELS as readonly string[]).includes("in_app"),
    );
  });
});
