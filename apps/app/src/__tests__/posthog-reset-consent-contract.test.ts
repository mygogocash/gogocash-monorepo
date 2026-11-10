// @vitest-environment happy-dom
import posthog, { type PostHog } from "posthog-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Vendor contract behind #5059, run against the REAL posthog-js (the render
// suite aliases that package to src/test-support/posthogJsStub.ts, which can
// only mirror what this file proves). posthog-js 1.438.12 keeps consent in its
// own store (lib/src/consent.js). reset() removes the stored value
// (posthog-core.js _reset -> consent.reset()), and a client with no stored
// value is opted out when `opt_out_capturing_by_default` is set (consent.js
// isRejected). capture() returns before before_send while opted out
// (posthog-core.js capture -> is_capturing()). createPostHogClient.web.ts sets
// that option, so a reset() on logout or an account switch switched capture
// off for the rest of the session.
//
// If a posthog-js bump changes any of this, fix the stub and the web client
// together instead of editing these expectations to fit.

let instanceCounter = 0;

function freshClient(): { client: PostHog; reached: string[] } {
  // A named instance and its own token keep consent (stored per token) apart
  // between tests; posthog.init on the default instance is a one-shot.
  const name = `consent_contract_${++instanceCounter}`;
  const reached: string[] = [];
  const client = posthog.init(
    `phc_${name}`,
    {
      api_host: "http://127.0.0.1:9",
      // The option under test, as createPostHogClient.web.ts sets it.
      opt_out_capturing_by_default: true,
      // Everything below only keeps the real SDK quiet and off the network.
      capture_pageview: false,
      autocapture: false,
      disable_session_recording: true,
      disable_surveys: true,
      advanced_disable_flags: true,
      disable_external_dependency_loading: true,
      request_batching: false,
      persistence: "memory",
      // happy-dom's user agent reads as a bot to posthog-js, which then drops
      // every event before it reaches before_send.
      opt_out_useragent_filter: true,
      // An event that gets this far was accepted for sending. null stops it
      // here, so nothing is ever sent.
      before_send: (event) => {
        if (event) reached.push(event.event);
        return null;
      },
    },
    name,
  );
  if (!client) throw new Error("posthog-js did not initialise a client");
  return { client, reached };
}

describe("posthog-js consent across reset() (the premise of #5059)", () => {
  beforeEach(() => {
    // reset() warns when it switches capture off; the test reads the state.
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("starts opted out and opts in on request", () => {
    const { client, reached } = freshClient();
    expect(client.has_opted_in_capturing()).toBe(false);

    client.opt_in_capturing({ captureEventName: false });
    client.capture("first");

    expect(client.has_opted_in_capturing()).toBe(true);
    expect(reached).toEqual(["first"]);
  });

  it("reset() clears the stored opt-in, so capture stops", () => {
    const { client, reached } = freshClient();
    client.opt_in_capturing({ captureEventName: false });
    client.capture("before_reset");

    client.reset();
    client.capture("after_reset");

    expect(client.has_opted_in_capturing()).toBe(false);
    expect(client.is_capturing()).toBe(false);
    expect(client.get_explicit_consent_status()).toBe("pending");
    expect(reached).toEqual(["before_reset"]);
  });

  it("opting in again after reset() restores capture", () => {
    const { client, reached } = freshClient();
    client.opt_in_capturing({ captureEventName: false });
    client.reset();

    client.opt_in_capturing({ captureEventName: false });
    client.capture("after_reopt_in");

    expect(client.has_opted_in_capturing()).toBe(true);
    expect(reached).toEqual(["after_reopt_in"]);
  });

  it("opting in before reset() does not survive it (the order matters)", () => {
    const { client, reached } = freshClient();

    client.opt_in_capturing({ captureEventName: false });
    client.reset();
    client.capture("after_reset");

    expect(reached).toEqual([]);
  });

  it("reset() does not turn an explicit opt-out into an opt-in", () => {
    const { client, reached } = freshClient();
    client.opt_out_capturing();

    client.reset();
    client.capture("after_reset");

    expect(client.has_opted_in_capturing()).toBe(false);
    expect(reached).toEqual([]);
  });

  it("an opt-out made after the opt-in is read as opted out before reset()", () => {
    const { client } = freshClient();
    client.opt_in_capturing({ captureEventName: false });
    client.opt_out_capturing();

    // The state a caller reads before it resets, to decide whether to opt in
    // again afterwards.
    expect(client.has_opted_in_capturing()).toBe(false);
  });

  it("stores a new landing pair on the first capture after reset(), which is the opt-in's own $opt_in", () => {
    const { client } = freshClient();
    client.opt_in_capturing({ captureEventName: false });
    client.capture("page");
    expect(client.get_property("$initial_person_info")).toBeDefined();

    client.reset();
    expect(client.get_property("$initial_person_info")).toBeUndefined();

    client.opt_in_capturing();
    expect(client.get_property("$initial_person_info")).toBeDefined();
  });
});
