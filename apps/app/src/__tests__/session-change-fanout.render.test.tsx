import { act } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

/*
 * Dozens of mounted components read the session through
 * useMobileSessionSnapshot and useAuthGuardSession. Each instance used to do
 * its own SecureStore read on mount and on every session change, and each
 * snapshot read broadcast a fresh object to every other instance. On Android
 * every read is a Keystore decrypt, so signing in (a session write, then the
 * profile sync's write) queued a few hundred of them and re-rendered every
 * consumer once per read. Production telemetry showed the result: every
 * request in flight right after sign-up completed in the same few
 * milliseconds, 3-8 s late, because the JS thread was busy.
 *
 * One read per mount wave or change, shared by all instances, and no
 * broadcast when the stored session did not actually change.
 */

// The render suite resolves react-native to its web build; pin a native OS so
// the guard takes its async SecureStore path.
vi.mock("react-native", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native")>();
  return { ...actual, Platform: { ...actual.Platform, OS: "android" } };
});

const storedSession = vi.fn<() => Promise<Record<string, unknown> | null>>();
const createAvailableSessionStore = vi.fn(async () => ({
  clearSession: vi.fn(async () => {}),
  getSession: storedSession,
  setSession: vi.fn(async () => {}),
}));

vi.mock("@mobile/auth/session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/auth/session")>();
  return {
    ...actual,
    readWebSessionSync: () => null,
    createAvailableSessionStore: () => createAvailableSessionStore(),
  };
});

vi.mock("@mobile/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/config/env")>();
  return {
    ...actual,
    getMobileEnv: () => ({ ...actual.getMobileEnv(), accountDataSource: "backend" }),
  };
});

// The harness's render() wraps every tree in LocaleProvider, whose server
// locale sync reads the same store. Render bare so only the probes count.
const { render } = await vi.importActual<typeof import("@testing-library/react")>(
  "@testing-library/react",
);

const { notifyMobileSessionChange } = await import("@mobile/auth/session");
const { resetMobileSessionSnapshotCacheForTests } = await import(
  "@mobile/auth/mobileSessionSnapshotCache"
);
const { getSharedSessionStore, resetSharedSessionStoreForTests } = await import(
  "@mobile/auth/sharedSessionStore"
);
const { useAuthGuardSession } = await import("@mobile/auth/useAuthGuardSession");
const { useMobileSessionSnapshot } = await import(
  "@mobile/auth/useMobileSessionSnapshot"
);

const CONSUMERS = 12;
const MEMBER_A = { _id: "member-a", access_token: "header.payload.signature" };

function SnapshotProbe({ log }: { log: unknown[] }) {
  log.push(useMobileSessionSnapshot());
  return null;
}

function GuardProbe({ log }: { log: unknown[] }) {
  log.push(useAuthGuardSession());
  return null;
}

// The snapshot reads through the shared store; seed it the way the existing
// snapshot tests do.
async function seedSharedStore() {
  await getSharedSessionStore(() => createAvailableSessionStore());
  createAvailableSessionStore.mockClear();
}

async function settle() {
  await act(async () => {
    for (let tick = 0; tick < 5; tick += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  });
}

afterEach(() => {
  storedSession.mockReset();
  createAvailableSessionStore.mockClear();
  resetSharedSessionStoreForTests();
  resetMobileSessionSnapshotCacheForTests();
});

describe("session change fan-out", () => {
  it("given many snapshot consumers > when they mount and the session changes > then the store is read once per wave", async () => {
    storedSession.mockResolvedValue({ ...MEMBER_A });
    await seedSharedStore();
    const logs = Array.from({ length: CONSUMERS }, () => [] as unknown[]);

    render(
      <>
        {logs.map((log, index) => (
          <SnapshotProbe key={index} log={log} />
        ))}
      </>,
    );
    await settle();

    expect(logs.every((log) => (log.at(-1) as typeof MEMBER_A | null)?._id === "member-a")).toBe(true);
    expect(storedSession).toHaveBeenCalledTimes(1);

    storedSession.mockClear();
    const snapshotsBefore = logs.map((log) => log.at(-1));
    const rendersBefore = logs.map((log) => log.length);

    act(() => {
      notifyMobileSessionChange();
    });
    await settle();

    expect(storedSession).toHaveBeenCalledTimes(1);
    // Same stored session: same object, no re-render anywhere.
    logs.forEach((log, index) => {
      expect(log.at(-1)).toBe(snapshotsBefore[index]);
    });
    expect(logs.map((log) => log.length)).toEqual(rendersBefore);
  });

  it("given a snapshot consumer > when the session really changes > then every consumer gets the new session", async () => {
    storedSession.mockResolvedValue({ ...MEMBER_A });
    await seedSharedStore();
    const logs = Array.from({ length: 3 }, () => [] as unknown[]);
    render(
      <>
        {logs.map((log, index) => (
          <SnapshotProbe key={index} log={log} />
        ))}
      </>,
    );
    await settle();

    storedSession.mockResolvedValue({ ...MEMBER_A, wallet: "0" });
    act(() => {
      notifyMobileSessionChange();
    });
    await settle();

    for (const log of logs) {
      expect(log.at(-1)).toEqual({ ...MEMBER_A, wallet: "0" });
    }
  });

  it("given many guard consumers > when they mount and the session changes > then the store is opened and read once per wave", async () => {
    storedSession.mockResolvedValue({ ...MEMBER_A });
    const logs = Array.from({ length: CONSUMERS }, () => [] as unknown[]);

    render(
      <>
        {logs.map((log, index) => (
          <GuardProbe key={index} log={log} />
        ))}
      </>,
    );
    await settle();

    for (const log of logs) {
      expect(log.at(-1)).toEqual({ isAuthed: true, ready: true });
    }
    expect(createAvailableSessionStore).toHaveBeenCalledTimes(1);
    expect(storedSession).toHaveBeenCalledTimes(1);

    createAvailableSessionStore.mockClear();
    storedSession.mockClear();
    storedSession.mockResolvedValue(null);

    act(() => {
      notifyMobileSessionChange();
    });
    await settle();

    expect(createAvailableSessionStore).toHaveBeenCalledTimes(1);
    expect(storedSession).toHaveBeenCalledTimes(1);
    for (const log of logs) {
      expect(log.at(-1)).toEqual({ isAuthed: false, ready: true });
    }
  });

  it("given the store cannot be opened > then guards still settle signed out instead of staying not ready", async () => {
    // AppProviders waits on the guard's ready flag; a guard that never
    // settles leaves the app on "Loading GoGoCash".
    createAvailableSessionStore.mockRejectedValueOnce(new Error("SecureStore unavailable"));
    const logs = Array.from({ length: 3 }, () => [] as unknown[]);

    render(
      <>
        {logs.map((log, index) => (
          <GuardProbe key={index} log={log} />
        ))}
      </>,
    );
    await settle();

    for (const log of logs) {
      expect(log.at(-1)).toEqual({ isAuthed: false, ready: true });
    }
  });
});
