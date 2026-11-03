import {
  ADMIN_V2_INVITE_CODE_BAD_MESSAGE,
  ADMIN_V2_OUT_OF_SCOPE_MESSAGE,
  ADMIN_V2_REFERRAL_JOURNEY_STEPS,
  type AdminV2InviteCodeJourney,
  type AdminV2InviteCodeJourneysResponse,
  type AdminV2ReferralJourneyStep,
} from "@gogocash/contracts";
import { describe, expect, it } from "vitest";

import { GENERIC_ERROR_MESSAGE } from "@/lib/getApiErrorMessage";

import { formatDateTimeLine } from "../format";
import {
  cookieNote,
  emptyWords,
  friendItems,
  friendLine,
  friendsJoinedWords,
  journeyStepLabel,
  noTimesWords,
  searchFailure,
  shownWords,
  stepItems,
} from "./inviteCodeJourneysModel";

const JOINED = "2026-11-01T07:20:00.000Z";
const OPENED = "2026-11-01T07:08:00.000Z";

/** One journey as the API answers it: every step listed, in the API's order. */
function journey(
  over: Partial<AdminV2InviteCodeJourney> & {
    reached?: AdminV2ReferralJourneyStep[];
  } = {},
): AdminV2InviteCodeJourney {
  const { reached = [], ...rest } = over;
  const consent = rest.consent_granted ?? true;
  return {
    friend_id: "665f0c0ffee00000000c0101",
    joined_at: JOINED,
    device: "iphone",
    link_shape: "ref",
    consent_granted: consent,
    first_seen_at: consent ? OPENED : null,
    last_seen_at: consent ? JOINED : null,
    steps: ADMIN_V2_REFERRAL_JOURNEY_STEPS.map((step) => ({
      step,
      reached: reached.includes(step),
      reached_at: consent && reached.includes(step) ? OPENED : null,
    })),
    stopped_at: reached.at(-1) ?? null,
    ...rest,
  };
}

function answer(
  over: Partial<AdminV2InviteCodeJourneysResponse> = {},
): AdminV2InviteCodeJourneysResponse {
  return {
    code: "GG7N2K",
    window_days: 90,
    since: "2026-08-03T07:20:00.000Z",
    total: 3,
    total_capped: false,
    journeys: [journey(), journey(), journey()],
    ...over,
  };
}

function many(count: number): AdminV2InviteCodeJourney[] {
  return Array.from({ length: count }, () => journey());
}

const VISITOR_STEPS: AdminV2ReferralJourneyStep[] = [
  "link_opened",
  "inviter_shown",
  "consent_shown",
  "consent_accepted",
  "signup_started",
  "signup_completed",
];

describe("the count of friends (#5402)", () => {
  it("every friend fits in one answer: the server's total, and no Showing line", () => {
    expect(friendsJoinedWords(answer())).toBe(
      "3 friends in Thailand joined through GG7N2K in the last 90 days.",
    );
    expect(shownWords(answer())).toBeNull();
  });

  it("one friend reads as one friend", () => {
    const one = answer({ total: 1, journeys: [journey()] });
    expect(friendsJoinedWords(one)).toBe(
      "1 friend in Thailand joined through GG7N2K in the last 90 days.",
    );
  });

  it("an exact total past one answer reads 50 of N", () => {
    const busy = answer({ code: "MANY64", total: 64, journeys: many(50) });
    expect(friendsJoinedWords(busy)).toBe(
      "64 friends in Thailand joined through MANY64 in the last 90 days.",
    );
    expect(shownWords(busy)).toBe("Showing the latest 50 of 64.");
  });

  it("a capped total is a floor and reads N or more, never as exact", () => {
    const capped = answer({
      code: "CAPPED",
      total: 500,
      total_capped: true,
      journeys: many(50),
    });
    expect(friendsJoinedWords(capped)).toBe(
      "500 or more friends in Thailand joined through CAPPED in the last 90 days.",
    );
    expect(shownWords(capped)).toBe("Showing the latest 50 of 500 or more.");
  });

  it("a capped total reads N or more even when every journey it lists is shown", () => {
    const capped = answer({ total: 2, total_capped: true, journeys: many(2) });
    expect(friendsJoinedWords(capped)).toBe(
      "2 or more friends in Thailand joined through GG7N2K in the last 90 days.",
    );
    expect(shownWords(capped)).toBe("Showing the latest 2 of 2 or more.");
  });

  it("counts take thousands commas", () => {
    const busy = answer({ total: 1284, journeys: many(50) });
    expect(friendsJoinedWords(busy)).toBe(
      "1,284 friends in Thailand joined through GG7N2K in the last 90 days.",
    );
    expect(shownWords(busy)).toBe("Showing the latest 50 of 1,284.");
  });

  it("no friend: says nobody in Thailand joined in the window, never whether the code exists", () => {
    const none = emptyWords(answer({ code: "ZZZZZZ", total: 0, journeys: [] }));
    expect(none.title).toBe(
      "No friend in Thailand joined through ZZZZZZ in the last 90 days",
    );
    expect(none.text).toBe(
      "A friend shows here once they create an account after opening this invite. A visitor who never joined is counted on the funnel, never listed.",
    );
  });

  it("no friend in a capped read: only the latest 500 records were checked, so it never says nobody joined (#5416 review)", () => {
    // The server stops at 500 joined records, then drops friends outside
    // Thailand and links opened after joining: a busy code can answer 0.
    const none = emptyWords(
      answer({ code: "BUSY01", total: 0, total_capped: true, journeys: [] }),
    );
    expect(none.title).toBe(
      "None of the latest 500 records for BUSY01 is a friend in Thailand who joined in the last 90 days",
    );
    expect(none.text).toBe(
      "This code has more records than one search reads, so the older ones were not checked. A visitor who never joined is counted on the funnel, never listed.",
    );
    expect(none.title).not.toMatch(/^No friend/);
  });
});

describe("one friend's steps and times (#5402)", () => {
  it("a friend who accepted cookies: each reached step with its time, the rest not reached", () => {
    const items = stepItems(
      journey({ reached: [...VISITOR_STEPS, "phone_verified"] }),
    );
    expect(items.map((item) => item.label)).toEqual([
      "Opened the link",
      "Link worked",
      "Saw the cookie banner",
      "Said no",
      "Accepted",
      "Started signing up",
      "Created an account",
      "Phone verified",
      "First activation",
      "First approved purchase",
    ]);
    expect(items[0]).toEqual({
      label: "Opened the link",
      value: formatDateTimeLine(OPENED),
    });
    expect(items[3]).toEqual({
      label: "Said no",
      value: "Not reached",
      tone: "muted",
    });
    expect(items[7].value).toBe(formatDateTimeLine(OPENED));
    expect(items[9]).toEqual({
      label: "First approved purchase",
      value: "Not reached",
      tone: "muted",
    });
    expect(noTimesWords(journey({ reached: VISITOR_STEPS }))).toBeNull();
  });

  it("a friend who said no to cookies: every reached step without a time, and the reason in words", () => {
    const refused = journey({
      consent_granted: false,
      reached: [
        "link_opened",
        "inviter_shown",
        "consent_shown",
        "consent_declined",
        "signup_started",
        "signup_completed",
      ],
    });
    const items = stepItems(refused);
    expect(items[0]).toEqual({
      label: "Opened the link",
      value: "Reached, no time",
      tone: "muted",
    });
    expect(items[3]).toEqual({
      label: "Said no",
      value: "Reached, no time",
      tone: "muted",
    });
    expect(items[4].value).toBe("Not reached");
    expect(noTimesWords(refused)).toBe(
      "This friend said no to cookies, so their steps show no times. Joined is when their account was made.",
    );
    expect(cookieNote(refused)).toBe("Said no to cookies: no times");
  });

  it("a friend who never answered the banner: no times either, in their own words", () => {
    const silent = journey({
      consent_granted: false,
      reached: ["link_opened", "inviter_shown", "signup_completed"],
    });
    expect(noTimesWords(silent)).toBe(
      "This friend did not accept cookies, so their steps show no times. Joined is when their account was made.",
    );
    expect(cookieNote(silent)).toBe("Did not accept cookies: no times");
    expect(stepItems(silent)[0].value).toBe("Reached, no time");
  });

  it("a time the server sent for a friend without consent is never drawn (founder rule, 15 Sep)", () => {
    const leaked = journey({
      consent_granted: false,
      first_seen_at: OPENED,
      last_seen_at: JOINED,
      reached: ["link_opened", "signup_completed"],
    });
    leaked.steps = leaked.steps.map((step) => ({
      ...step,
      reached_at: step.reached ? OPENED : null,
    }));
    const shown = [
      ...stepItems(leaked).map((item) => item.value),
      ...friendItems(leaked)
        .filter((item) => item.label !== "Joined")
        .map((item) => item.value),
    ];
    expect(shown).not.toContain(formatDateTimeLine(OPENED));
    expect(shown).not.toContain(formatDateTimeLine(JOINED));
  });

  it("the friend's facts: member ID in mono with Copy, joined, device, link, cookies, first opened and last seen", () => {
    const items = friendItems(journey({ reached: VISITOR_STEPS }));
    expect(items).toEqual([
      {
        label: "Member ID",
        value: "665f0c0ffee00000000c0101",
        mono: true,
        copy: { text: "665f0c0ffee00000000c0101", label: "Copy member ID" },
      },
      { label: "Joined", value: formatDateTimeLine(JOINED) },
      { label: "Device", value: "iPhone" },
      { label: "Link", value: "Short link" },
      { label: "Cookies", value: "Accepted" },
      { label: "First opened", value: formatDateTimeLine(OPENED) },
      { label: "Last seen", value: formatDateTimeLine(JOINED) },
    ]);
  });

  it("a friend without consent: the join time still shows, the visit times do not", () => {
    const items = friendItems(
      journey({
        consent_granted: false,
        link_shape: "referral_id",
        device: "android",
        reached: ["link_opened", "consent_declined"],
      }),
    );
    const value = (label: string) => items.find((item) => item.label === label);
    expect(value("Joined")?.value).toBe(formatDateTimeLine(JOINED));
    expect(value("Device")?.value).toBe("Other Android");
    expect(value("Link")?.value).toBe("Full link");
    expect(value("Cookies")).toEqual({
      label: "Cookies",
      value: "Said no",
      tone: "muted",
    });
    expect(value("First opened")).toEqual({
      label: "First opened",
      value: "No time",
      tone: "muted",
    });
    expect(value("Last seen")?.value).toBe("No time");
  });

  it("a friend who never answered the banner reads No answer, never Said no", () => {
    const items = friendItems(
      journey({
        consent_granted: false,
        reached: ["link_opened", "inviter_shown", "consent_shown"],
      }),
    );
    expect(items.find((item) => item.label === "Cookies")).toEqual({
      label: "Cookies",
      value: "No answer",
      tone: "muted",
    });
  });

  it("the list line: device and the furthest step reached", () => {
    expect(
      friendLine(journey({ reached: [...VISITOR_STEPS, "phone_verified"] })),
    ).toBe("iPhone · Furthest step: Phone verified");
    expect(friendLine(journey({ device: "mac", reached: [] }))).toBe(
      "Mac · No step recorded",
    );
    expect(cookieNote(journey({ reached: VISITOR_STEPS }))).toBeNull();
  });

  it("a LINE link, no link reported, and a step the page does not know yet", () => {
    const items = friendItems(journey({ link_shape: "liff_state" }));
    expect(items.find((item) => item.label === "Link")?.value).toBe(
      "LINE link",
    );
    const none = friendItems(journey({ link_shape: null }));
    expect(none.find((item) => item.label === "Link")?.value).toBe("—");
    // A step the API adds later shows as sent, never vanishes.
    expect(journeyStepLabel("referral_bonus_paid")).toBe("referral_bonus_paid");
  });
});

describe("a search that did not answer (#5402)", () => {
  /** What the admin client rejects with when the server answers. */
  function reply(status: number, message: string) {
    return {
      status,
      data: {
        statusCode: status,
        message,
        timestamp: "2026-11-03T05:00:00.000Z",
        path: "/admin/referral-funnel/journeys?code=[redacted]",
      },
    };
  }

  it("a 400 is a code that is not valid, in the server's words", () => {
    expect(searchFailure(reply(400, ADMIN_V2_INVITE_CODE_BAD_MESSAGE))).toEqual(
      { kind: "invalid", words: ADMIN_V2_INVITE_CODE_BAD_MESSAGE },
    );
    expect(
      searchFailure(
        reply(400, "code must be shorter than or equal to 64 characters"),
      ),
    ).toEqual({
      kind: "invalid",
      words: "code must be shorter than or equal to 64 characters",
    });
  });

  it("a 403 is a refusal in the server's words, also as a raw axios error", () => {
    expect(searchFailure(reply(403, ADMIN_V2_OUT_OF_SCOPE_MESSAGE))).toEqual({
      kind: "refused",
      words: ADMIN_V2_OUT_OF_SCOPE_MESSAGE,
    });
    const axios = Object.assign(new Error("Request failed"), {
      response: reply(403, ADMIN_V2_OUT_OF_SCOPE_MESSAGE),
    });
    expect(searchFailure(axios)).toEqual({
      kind: "refused",
      words: ADMIN_V2_OUT_OF_SCOPE_MESSAGE,
    });
  });

  it("a 5xx, an edge timeout or no answer at all could not load, and keeps the words", () => {
    expect(searchFailure(reply(500, "Internal server error"))).toEqual({
      kind: "failed",
      words: "Internal server error",
    });
    expect(searchFailure({ status: 504, data: "" })).toEqual({
      kind: "failed",
      words: GENERIC_ERROR_MESSAGE,
    });
    const offline = new Error(
      "Couldn't reach the server. Check your connection and try again.",
    );
    expect(searchFailure(offline)).toEqual({
      kind: "failed",
      words: "Couldn't reach the server. Check your connection and try again.",
    });
  });

  it("a 429 (the rate limit) could not load and can be tried again: never a refusal", () => {
    expect(searchFailure(reply(429, "Too many requests"))).toEqual({
      kind: "failed",
      words: "Too many requests",
    });
  });

  it("a 404 (a route that is not there) could not load: never marks the admin's code as not valid", () => {
    expect(
      searchFailure(reply(404, "Cannot GET /admin/referral-funnel/journeys")),
    ).toEqual({
      kind: "failed",
      words: "Cannot GET /admin/referral-funnel/journeys",
    });
  });

  it("a 403 with no words of its own reads the permission sentence", () => {
    expect(searchFailure({ status: 403, data: "" })).toEqual({
      kind: "refused",
      words:
        "You don't have permission to do that. Ask an administrator if you need access.",
    });
  });
});
