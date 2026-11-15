import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";
import overlayEn from "@mobile/messages/mobile-overlay.en.json";
import overlayTh from "@mobile/messages/mobile-overlay.th.json";
import overlayVi from "@mobile/messages/mobile-overlay.vi.json";
import { MAINTENANCE_WRITES_PAUSED_CODE } from "@mobile/maintenance/maintenanceWrites";

// #6406 Part 2. The code is written once in the API and once in the app. It is
// not in packages/contracts (a locked path), so this test is what stops the two
// copies from drifting apart.

const here = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(here, "../..");
const repoRoot = path.resolve(appRoot, "../..");
const read = (file: string) => fs.readFileSync(file, "utf8");

const apiGate = read(
  path.join(repoRoot, "apps/api/src/common/maintenance-gate.ts"),
);

function apiConstant(name: string): string {
  const match = new RegExp(
    `export const ${name}\\s*=\\s*\\n?\\s*'([^']+)'`,
  ).exec(apiGate);
  if (!match) throw new Error(`${name} not found in maintenance-gate.ts`);
  return match[1] as string;
}

// The approved English, character for character (founder, #6406).
const APPROVED_EN =
  "GoGoCash is moving to a faster system. You can still browse. Saving changes and signing in are paused for a short time. Please try again soon.";
const APPROVED_TH =
  "GoGoCash กำลังย้ายไปใช้ระบบที่เร็วขึ้น คุณยังเลือกดูได้ตามปกติ แต่การบันทึกการเปลี่ยนแปลงและการเข้าสู่ระบบจะหยุดชั่วคราว โปรดลองใหม่อีกครั้งในอีกสักครู่";
const APPROVED_VI =
  "GoGoCash đang chuyển sang một hệ thống nhanh hơn. Bạn vẫn có thể xem nội dung như bình thường. Việc lưu thay đổi và đăng nhập sẽ tạm dừng trong thời gian ngắn. Vui lòng thử lại sau.";

describe("#6406 the maintenance code is the same in the API and the app", () => {
  it("the app's code equals the API's code", () => {
    expect(MAINTENANCE_WRITES_PAUSED_CODE).toBe(
      apiConstant("MAINTENANCE_WRITES_PAUSED_CODE"),
    );
    expect(MAINTENANCE_WRITES_PAUSED_CODE).toBe("MAINTENANCE_WRITES_PAUSED");
  });

  it("the English the app shows is the English the API sends", () => {
    expect(apiConstant("MAINTENANCE_WRITES_PAUSED_MESSAGE")).toBe(APPROVED_EN);
  });

  it("the code is not copied into packages/contracts", () => {
    const contracts = path.join(repoRoot, "packages/contracts");
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === "node_modules" || entry.name === "dist") continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(ts|tsx|json)$/.test(entry.name)) {
          if (read(full).includes("MAINTENANCE_WRITES_PAUSED")) hits.push(full);
        }
      }
    };
    walk(contracts);
    expect(hits).toEqual([]);
  });
});

describe("#6406 the notice copy", () => {
  const keys = ["maintenanceWritesPausedNotice"] as const;

  it("is in all three overlay files under one key, with the approved English", () => {
    for (const key of keys) {
      expect((overlayEn as Record<string, string>)[key]).toBe(APPROVED_EN);
      expect((overlayTh as Record<string, string>)[key]).toBe(APPROVED_TH);
      expect((overlayVi as Record<string, string>)[key]).toBe(APPROVED_VI);
    }
  });

  it("resolves through tc() to the pinned Thai and Vietnamese, and English stays English", () => {
    expect(translateCopy(APPROVED_EN, "en")).toBe(APPROVED_EN);
    expect(translateCopy(APPROVED_EN, "th")).toBe(APPROVED_TH);
    expect(translateCopy(APPROVED_EN, "vi")).toBe(APPROVED_VI);
  });

  it("the dismiss label is an existing catalogue line with Thai and Vietnamese", () => {
    expect(translateCopy("Dismiss", "th")).not.toBe("Dismiss");
    expect(translateCopy("Dismiss", "vi")).not.toBe("Dismiss");
  });

  it("shows no HTTP status or error code to the member", () => {
    for (const text of [APPROVED_EN, APPROVED_TH, APPROVED_VI]) {
      expect(text).not.toMatch(/503|MAINTENANCE_WRITES_PAUSED|HTTP/);
    }
  });
});

describe("#6406 only a server that sends the code can show the notice", () => {
  const maintenanceFiles = fs
    .readdirSync(path.join(appRoot, "src/maintenance"))
    .filter((name) => /\.tsx?$/.test(name) && !/\.test\./.test(name));

  it("no maintenance file reads a build-time flag or an env variable", () => {
    expect(maintenanceFiles.length).toBeGreaterThan(0);
    for (const name of maintenanceFiles) {
      const source = read(path.join(appRoot, "src/maintenance", name));
      expect(source, name).not.toMatch(
        /EXPO_PUBLIC_|process\.env|getMobileEnv/,
      );
    }
  });

  it("featureFlags.ts has no maintenance flag", () => {
    expect(read(path.join(appRoot, "src/config/featureFlags.ts"))).not.toMatch(
      /maintenance/i,
    );
  });

  it("AppProviders mounts the notice exactly once", () => {
    const source = read(path.join(appRoot, "src/providers/AppProviders.tsx"));
    expect(source).toContain(
      'import { MaintenanceNotice } from "@mobile/maintenance/MaintenanceNotice";',
    );
    expect(source.match(/<MaintenanceNotice\s*\/>/g)).toHaveLength(1);
  });
});
