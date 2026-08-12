import { describe, expect, it } from "vitest";
import { diffEntities, type DesiredEntity, type RemoteEntity } from "../diff.ts";

/**
 * #1728 — plan reported drift on every freshly-applied asset.
 *
 * `diff.test.ts` compares payload-shaped fixtures against payload-shaped
 * fixtures, so it never exercised the thing that actually breaks: PostHog does
 * not echo an entity back in the shape we sent it. It enriches. An action step
 * comes back carrying `id`, `tag_name`, `text`, `href`, `selector`, `url`,
 * `url_matching` and `name`, all null; an insight query comes back with
 * `dateRange`, `trendsFilter`, `filterTestAccounts`, `breakdownFilter` and a
 * `math`/`kind` on every series entry; a cohort's filter values gain defaults.
 *
 * A deep-equality check on `steps` / `filters` / `query` therefore can never
 * match, which is why a production plan reported 45 updates and zero noops
 * seconds after a clean apply.
 *
 * The fixtures below are API-shaped: the desired side is exactly what
 * `translate.ts` emits, the remote side is that same entity as PostHog returns
 * it. A correct differ calls these a noop.
 */
describe("#1728 — a freshly-applied entity re-plans as a noop", () => {
  it("action: PostHog fills every unused step selector with null", () => {
    const desired: DesiredEntity[] = [
      {
        key: "activated_shopper",
        name: "Activated Shopper",
        payload: {
          name: "Activated Shopper",
          description: "Member completed activation",
          steps: [
            {
              event: "activation_completed",
              properties: [
                { key: "source", value: "deeplink", operator: "exact", type: "event" },
              ],
            },
          ],
        },
      },
    ];

    const remote: RemoteEntity[] = [
      {
        id: 4821,
        name: "Activated Shopper",
        description: "Member completed activation",
        // exactly what the API returns: our fields, plus the nulled selectors
        steps: [
          {
            id: 9001,
            event: "activation_completed",
            tag_name: null,
            text: null,
            text_matching: null,
            href: null,
            href_matching: null,
            selector: null,
            url: null,
            url_matching: null,
            name: null,
            properties: [
              { key: "source", value: "deeplink", operator: "exact", type: "event" },
            ],
          },
        ],
        created_at: "2026-08-12T02:31:06Z",
        deleted: false,
      },
    ];

    expect(diffEntities("action", desired, remote)[0].action).toBe("noop");
  });

  it("cohort: PostHog defaults the filter group", () => {
    const desired: DesiredEntity[] = [
      {
        key: "power_user",
        name: "Power User (3+ active days / 7)",
        payload: {
          name: "Power User (3+ active days / 7)",
          is_static: false,
          filters: {
            properties: {
              type: "AND",
              values: [{ type: "behavioral", key: "app_open", value: "performed_event" }],
            },
          },
        },
      },
    ];

    const remote: RemoteEntity[] = [
      {
        id: 77,
        name: "Power User (3+ active days / 7)",
        is_static: false,
        filters: {
          properties: {
            type: "AND",
            values: [
              {
                type: "behavioral",
                key: "app_open",
                value: "performed_event",
                // defaults the API adds
                negation: false,
                event_type: "events",
                time_value: null,
                time_interval: null,
              },
            ],
          },
        },
        count: 1042,
        created_at: "2026-08-12T02:31:07Z",
      },
    ];

    expect(diffEntities("cohort", desired, remote)[0].action).toBe("noop");
  });

  it("insight: PostHog fills the query with its schema defaults", () => {
    const desired: DesiredEntity[] = [
      {
        key: "weekly_activated_shoppers",
        name: "Weekly Activated Shoppers",
        payload: {
          name: "Weekly Activated Shoppers",
          query: {
            kind: "TrendsQuery",
            interval: "week",
            series: [{ kind: "EventsNode", event: "activation_completed" }],
          },
        },
      },
    ];

    const remote: RemoteEntity[] = [
      {
        id: 5150,
        name: "Weekly Activated Shoppers",
        query: {
          kind: "TrendsQuery",
          interval: "week",
          series: [
            {
              kind: "EventsNode",
              event: "activation_completed",
              math: "total",
              name: "activation_completed",
              custom_name: null,
              properties: [],
            },
          ],
          dateRange: { date_from: "-7d", date_to: null },
          trendsFilter: { display: "ActionsLineGraph" },
          filterTestAccounts: false,
          breakdownFilter: null,
          compareFilter: null,
        },
        short_id: "aBcD1234",
      },
    ];

    expect(diffEntities("insight", desired, remote)[0].action).toBe("noop");
  });
});

/**
 * The leniency above is bounded: the manifest owns the fields it declares, so
 * extra remote keys are not drift — but anything it does declare still is.
 */
describe("#1728 — real drift is still caught", () => {
  const desired: DesiredEntity[] = [
    {
      key: "weekly_activated_shoppers",
      name: "Weekly Activated Shoppers",
      payload: {
        name: "Weekly Activated Shoppers",
        query: {
          kind: "TrendsQuery",
          interval: "week",
          series: [{ kind: "EventsNode", event: "activation_completed" }],
        },
      },
    },
  ];

  const remoteWith = (query: unknown): RemoteEntity[] => [
    { id: 5150, name: "Weekly Activated Shoppers", query, short_id: "aBcD1234" },
  ];

  it("a hand edit to a declared nested value is drift", () => {
    const plan = diffEntities(
      "insight",
      desired,
      remoteWith({
        kind: "TrendsQuery",
        interval: "month", // someone changed it in the PostHog UI
        series: [{ kind: "EventsNode", event: "activation_completed", math: "total" }],
      }),
    );
    expect(plan[0].action).toBe("update");
    expect(plan[0].changes).toContain("query");
  });

  it("a declared nested key going missing is drift", () => {
    const plan = diffEntities(
      "insight",
      desired,
      remoteWith({ kind: "TrendsQuery", series: [{ kind: "EventsNode", event: "activation_completed" }] }),
    );
    expect(plan[0].action).toBe("update");
  });

  it("an extra array member is drift — series and steps are ordered", () => {
    const plan = diffEntities(
      "insight",
      desired,
      remoteWith({
        kind: "TrendsQuery",
        interval: "week",
        series: [
          { kind: "EventsNode", event: "activation_completed", math: "total" },
          { kind: "EventsNode", event: "something_else", math: "total" },
        ],
      }),
    );
    expect(plan[0].action).toBe("update");
  });

  it("array order is drift, not noise", () => {
    const two: DesiredEntity[] = [
      {
        key: "k",
        name: "N",
        payload: { query: { series: [{ event: "a" }, { event: "b" }] } },
      },
    ];
    const plan = diffEntities("insight", two, [
      { id: 1, name: "N", query: { series: [{ event: "b" }, { event: "a" }] } },
    ]);
    expect(plan[0].action).toBe("update");
  });
});

/**
 * Second production plan after the `satisfies` fix (run gp27n2wqvp): 45 false
 * updates fell to 13, all insights whose series reference an ACTION. Their
 * payload carries `name: series.name` with `series.name` undefined —
 * `JSON.stringify` drops undefined-valued keys, so the field was never sent to
 * PostHog, but the differ still compared it against the name PostHog derived.
 * Event-ref series default the name and were clean, which is why exactly the
 * action-ref insights kept drifting.
 */
describe("#1728 — an undefined declared key was never sent, so it is not drift", () => {
  it("insight: ActionsNode with name: undefined re-plans as a noop", () => {
    const desired: DesiredEntity[] = [
      {
        key: "weekly_activated_shoppers",
        name: "Weekly Activated Shoppers",
        payload: {
          name: "Weekly Activated Shoppers",
          query: {
            kind: "TrendsQuery",
            interval: "week",
            series: [{ kind: "ActionsNode", id: 4821, name: undefined, math: "dau" }],
          },
        },
      },
    ];
    const remote: RemoteEntity[] = [
      {
        id: 5150,
        name: "Weekly Activated Shoppers",
        query: {
          kind: "TrendsQuery",
          interval: "week",
          series: [
            { kind: "ActionsNode", id: 4821, name: "Activated Shopper", math: "dau" },
          ],
        },
      },
    ];
    expect(diffEntities("insight", desired, remote)[0].action).toBe("noop");
  });

  it("but a DEFINED name that differs is still drift", () => {
    const desired: DesiredEntity[] = [
      {
        key: "k",
        name: "N",
        payload: {
          query: { series: [{ kind: "ActionsNode", id: 1, name: "Declared Name" }] },
        },
      },
    ];
    const remote: RemoteEntity[] = [
      { id: 9, name: "N", query: { series: [{ kind: "ActionsNode", id: 1, name: "Other" }] } },
    ];
    expect(diffEntities("insight", desired, remote)[0].action).toBe("update");
  });
});
