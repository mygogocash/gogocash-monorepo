import { afterEach, describe, expect, it, vi } from "vitest";

type LoaderModule = typeof import("./thaiPostalLookupLoader");

// The 82 KB postcode dataset loads on first postcode input instead of with the
// profile tab. The loader must hand back the real lookup, load it once for
// concurrent callers, and let a failed load be retried.

async function freshLoader(): Promise<LoaderModule> {
  vi.resetModules();
  return import("./thaiPostalLookupLoader");
}

afterEach(() => {
  vi.doUnmock("@mobile/data/thaiPostalLookup");
  vi.resetModules();
});

describe("loadThaiPostcodeLookup", () => {
  it("has nothing loaded until someone asks", async () => {
    const loader = await freshLoader();
    expect(loader.getLoadedThaiPostcodeLookup()).toBeNull();
  });

  it("resolves the real lookup and caches it", async () => {
    const loader = await freshLoader();
    const lookup = await loader.loadThaiPostcodeLookup();

    expect(lookup("50000")?.province?.en).toBe("Chiang Mai");
    expect(lookup("83000")?.provinceAmbiguous).toBe(true);
    expect(lookup("123")).toBeNull();
    expect(loader.getLoadedThaiPostcodeLookup()).toBe(lookup);
    await expect(loader.loadThaiPostcodeLookup()).resolves.toBe(lookup);
  });

  it("shares one load between concurrent callers", async () => {
    vi.resetModules();
    const factory = vi.fn(async () => ({
      lookupThaiPostcode: () => null,
    }));
    vi.doMock("@mobile/data/thaiPostalLookup", factory);
    const loader = await import("./thaiPostalLookupLoader");

    const [first, second] = await Promise.all([
      loader.loadThaiPostcodeLookup(),
      loader.loadThaiPostcodeLookup(),
    ]);

    expect(first).toBe(second);
    expect(factory).toHaveBeenCalledTimes(1);
  });

  it("retries after a failed load instead of caching the failure", async () => {
    vi.resetModules();
    let attempts = 0;
    vi.doMock("@mobile/data/thaiPostalLookup", async () => {
      attempts += 1;
      if (attempts === 1) {
        throw new Error("chunk failed");
      }
      return { lookupThaiPostcode: () => null };
    });
    const loader = await import("./thaiPostalLookupLoader");

    await expect(loader.loadThaiPostcodeLookup()).rejects.toThrow();
    expect(loader.getLoadedThaiPostcodeLookup()).toBeNull();

    await expect(loader.loadThaiPostcodeLookup()).resolves.toBeTypeOf("function");
    expect(attempts).toBe(2);
  });
});
