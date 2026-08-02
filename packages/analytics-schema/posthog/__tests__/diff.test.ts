import { describe, expect, it } from "vitest";
import { diffEntities, type DesiredEntity, type RemoteEntity } from "../diff.ts";

describe("diffEntities", () => {
  it("given no remote match by name > then plans a create with no changes list", () => {
    const desired: DesiredEntity[] = [
      { key: "activated_shopper", name: "Activated Shopper", payload: { name: "Activated Shopper", steps: [] } },
    ];
    const remote: RemoteEntity[] = [];

    const plan = diffEntities("action", desired, remote);

    expect(plan).toEqual([
      { kind: "action", key: "activated_shopper", name: "Activated Shopper", action: "create", changes: [] },
    ]);
  });

  it("given a remote entity with identical comparable fields > then plans a noop (idempotent)", () => {
    const desired: DesiredEntity[] = [
      {
        key: "activated_shopper",
        name: "Activated Shopper",
        payload: { name: "Activated Shopper", description: "d", steps: [{ event: "affiliate_link_opened" }] },
      },
    ];
    const remote: RemoteEntity[] = [
      {
        id: 1,
        name: "Activated Shopper",
        description: "d",
        steps: [{ event: "affiliate_link_opened" }],
      },
    ];

    const plan = diffEntities("action", desired, remote);

    expect(plan).toEqual([
      { kind: "action", key: "activated_shopper", name: "Activated Shopper", action: "noop", changes: [] },
    ]);
  });

  it("given a remote entity with drifted fields > then plans an update naming only the drifted field keys", () => {
    const desired: DesiredEntity[] = [
      {
        key: "activated_shopper",
        name: "Activated Shopper",
        payload: { name: "Activated Shopper", description: "new description", steps: [] },
      },
    ];
    const remote: RemoteEntity[] = [
      { id: 1, name: "Activated Shopper", description: "old description", steps: [] },
    ];

    const plan = diffEntities("action", desired, remote);

    expect(plan).toEqual([
      {
        kind: "action",
        key: "activated_shopper",
        name: "Activated Shopper",
        action: "update",
        remoteId: 1,
        changes: ["description"],
      },
    ]);
  });

  it("given field order differences in nested objects/arrays > then treats them as equal (stable comparison)", () => {
    const desired: DesiredEntity[] = [
      {
        key: "k",
        name: "K",
        payload: { name: "K", steps: [{ event: "e", properties: [{ key: "a", value: 1 }] }] },
      },
    ];
    const remote: RemoteEntity[] = [
      { id: 5, name: "K", steps: [{ properties: [{ value: 1, key: "a" }], event: "e" }] },
    ];

    const plan = diffEntities("action", desired, remote);
    expect(plan[0]).toMatchObject({ action: "noop" });
  });

  it("given multiple desired entities > then returns one plan entry per desired entity, order preserved", () => {
    const desired: DesiredEntity[] = [
      { key: "a", name: "A", payload: { name: "A" } },
      { key: "b", name: "B", payload: { name: "B" } },
    ];

    const plan = diffEntities("cohort", desired, []);

    expect(plan.map((p) => p.key)).toEqual(["a", "b"]);
    expect(plan.every((p) => p.kind === "cohort")).toBe(true);
  });

  it("never includes an entity's actual field values in the changes list — field names only", () => {
    const desired: DesiredEntity[] = [
      { key: "k", name: "K", payload: { name: "K", secretish: "should-not-leak-verbatim" } },
    ];
    const remote: RemoteEntity[] = [{ id: 1, name: "K", secretish: "old-value" }];

    const plan = diffEntities("insight", desired, remote);
    const serialized = JSON.stringify(plan);
    expect(serialized).not.toContain("should-not-leak-verbatim");
    expect(serialized).not.toContain("old-value");
    expect(plan[0].changes).toEqual(["secretish"]);
  });
});
