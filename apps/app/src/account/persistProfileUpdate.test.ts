import { beforeEach, describe, expect, it, vi } from "vitest";

import { persistProfileUpdate } from "./persistProfileUpdate";

const put = vi.fn();

vi.mock("@mobile/api/sharedClient", () => ({
  getSharedMobileApiClient: async () => ({ put }),
}));

type Deferred<T> = {
  promise: Promise<T>;
  reject: (reason?: unknown) => void;
  resolve: (value: T) => void;
};

function deferred<T>(): Deferred<T> {
  let reject: Deferred<T>["reject"] = () => undefined;
  let resolve: Deferred<T>["resolve"] = () => undefined;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    reject = rejectPromise;
    resolve = resolvePromise;
  });
  return { promise, reject, resolve };
}

const identity = (accountId: string) => ({
  accessToken: `token-${accountId}`,
  accountId,
});

const profile = (accountId: string, legalAddress: string) => ({
  _id: accountId,
  legal_address: legalAddress,
  provider: "phone",
  username: accountId,
});

beforeEach(() => {
  put.mockReset();
});

describe("persistProfileUpdate account ordering", () => {
  it("continues the same-account queue after an earlier save fails", async () => {
    const first = deferred<ReturnType<typeof profile>>();
    const second = deferred<ReturnType<typeof profile>>();
    put
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);

    const firstSave = persistProfileUpdate(
      "https://api.test",
      { legal_address: "Old intent" },
      identity("queue-a"),
    );
    const secondSave = persistProfileUpdate(
      "https://api.test",
      { legal_address: "New intent" },
      identity("queue-a"),
    );

    await vi.waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    first.reject(new Error("first save failed"));
    await expect(firstSave).rejects.toThrow("first save failed");
    await vi.waitFor(() => expect(put).toHaveBeenCalledTimes(2));

    second.resolve(profile("queue-a", "New intent"));
    await expect(secondSave).resolves.toMatchObject({
      legal_address: "New intent",
    });
  });

  it("lets another account save while the first account is pending", async () => {
    const accountA = deferred<ReturnType<typeof profile>>();
    const accountB = deferred<ReturnType<typeof profile>>();
    put
      .mockImplementationOnce(() => accountA.promise)
      .mockImplementationOnce(() => accountB.promise);

    const saveA = persistProfileUpdate(
      "https://api.test",
      { legal_address: "A address" },
      identity("parallel-a"),
    );
    const saveB = persistProfileUpdate(
      "https://api.test",
      { legal_address: "B address" },
      identity("parallel-b"),
    );

    await vi.waitFor(() => expect(put).toHaveBeenCalledTimes(2));
    accountB.resolve(profile("parallel-b", "B address"));
    await expect(saveB).resolves.toMatchObject({ legal_address: "B address" });

    accountA.resolve(profile("parallel-a", "A address"));
    await expect(saveA).resolves.toMatchObject({ legal_address: "A address" });
  });

  it("removes a settled tail so the next save dispatches immediately", async () => {
    put
      .mockResolvedValueOnce(profile("cleanup-a", "First address"))
      .mockResolvedValueOnce(profile("cleanup-a", "Second address"));

    await persistProfileUpdate(
      "https://api.test",
      { legal_address: "First address" },
      identity("cleanup-a"),
    );
    expect(put).toHaveBeenCalledTimes(1);

    const secondSave = persistProfileUpdate(
      "https://api.test",
      { legal_address: "Second address" },
      identity("cleanup-a"),
    );
    await vi.waitFor(() => expect(put).toHaveBeenCalledTimes(2));
    await expect(secondSave).resolves.toMatchObject({
      legal_address: "Second address",
    });
  });
});
