import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const appDir = path.dirname(fileURLToPath(import.meta.url));
const adminRoot = path.resolve(appDir, "../..");
const publicDir = path.join(adminRoot, "public");

function read(rel: string) {
  return readFileSync(path.join(adminRoot, rel));
}

function pngSize(bytes: Buffer): { width: number; height: number } {
  expect(
    bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
  ).toBe(true);
  return {
    width: bytes.readUInt32BE(16),
    height: bytes.readUInt32BE(20),
  };
}

/** PNG-in-ICO directory, same layout as the customer-app favicon. */
function icoPngSizes(bytes: Buffer): number[] {
  expect([...bytes.subarray(0, 4)]).toEqual([0, 0, 1, 0]);
  const count = bytes.readUInt16LE(4);
  const sizes: number[] = [];
  for (let i = 0; i < count; i++) {
    const entry = 6 + i * 16;
    const width = bytes[entry] || 256;
    const height = bytes[entry + 1] || 256;
    const size = bytes.readUInt32LE(entry + 8);
    const offset = bytes.readUInt32LE(entry + 12);
    const payload = bytes.subarray(offset, offset + size);
    expect(
      payload
        .subarray(0, 8)
        .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
    ).toBe(true);
    expect(width).toBe(height);
    sizes.push(width);
  }
  return sizes;
}

describe("admin tab favicon", () => {
  it("given the App Router favicon.ico > then it carries 16/32/48 GO PNGs so a retina tab is not a 16px upscale", () => {
    // Chrome's tab uses /favicon.ico. Next 16 advertises the ICO's largest
    // face as sizes=48x48, so a 16-only ICO was upscaled on retina.
    expect(
      icoPngSizes(read("src/app/favicon.ico")).sort((a, b) => a - b),
    ).toEqual([16, 32, 48]);
  });

  it("given the public 16/32 PNGs > then they are the same GO rasters packed into the ICO", () => {
    const fav16 = readFileSync(path.join(publicDir, "favicon-16x16.png"));
    const fav32 = readFileSync(path.join(publicDir, "favicon-32x32.png"));
    expect(pngSize(fav16)).toEqual({ width: 16, height: 16 });
    expect(pngSize(fav32)).toEqual({ width: 32, height: 32 });

    const ico = read("src/app/favicon.ico");
    const count = ico.readUInt16LE(4);
    const bySize = new Map<number, Buffer>();
    for (let i = 0; i < count; i++) {
      const entry = 6 + i * 16;
      const width = ico[entry] || 256;
      const size = ico.readUInt32LE(entry + 8);
      const offset = ico.readUInt32LE(entry + 12);
      bySize.set(width, ico.subarray(offset, offset + size));
    }
    expect(Buffer.compare(bySize.get(16)!, fav16)).toBe(0);
    expect(Buffer.compare(bySize.get(32)!, fav32)).toBe(0);
  });
});
