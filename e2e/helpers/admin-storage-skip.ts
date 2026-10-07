import fs from "node:fs";
import path from "node:path";
import { test } from "@playwright/test";

export const EMPTY_ADMIN_STORAGE_STATE = {
  cookies: [] as const,
  origins: [] as const,
};

const SKIP_REL = path.join(".e2e", "admin-storage.skip.txt");

export function adminStorageSkipPath(authFile: string): string {
  return path.join(path.dirname(authFile), "admin-storage.skip.txt");
}

export function readAdminStorageSkipReason(): string | null {
  const candidates = [
    path.resolve(process.cwd(), SKIP_REL),
    path.resolve(process.cwd(), "..", "..", SKIP_REL),
  ];
  for (const skipPath of candidates) {
    try {
      const text = fs.readFileSync(skipPath, "utf8").trim();
      if (text) {
        return text;
      }
    } catch {
      // try next candidate
    }
  }
  return null;
}

export function hasUsableAdminStorage(authFile: string): boolean {
  if (fs.existsSync(adminStorageSkipPath(authFile))) {
    return false;
  }
  if (!fs.existsSync(authFile)) {
    return false;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(authFile, "utf8")) as {
      cookies?: unknown[];
    };
    return Array.isArray(parsed.cookies) && parsed.cookies.length > 0;
  } catch {
    return false;
  }
}

export function writeAdminStorageSkip(authFile: string, reason: string): void {
  fs.mkdirSync(path.dirname(authFile), { recursive: true });
  fs.writeFileSync(authFile, `${JSON.stringify(EMPTY_ADMIN_STORAGE_STATE, null, 2)}\n`);
  fs.writeFileSync(adminStorageSkipPath(authFile), `${reason}\n`);
}

export function clearAdminStorageSkip(authFile: string): void {
  const skipPath = adminStorageSkipPath(authFile);
  if (fs.existsSync(skipPath)) {
    fs.unlinkSync(skipPath);
  }
}

export function skipAdminUiIfHostedStorageMissing(): void {
  const reason = readAdminStorageSkipReason();
  if (reason) {
    test.skip(true, reason);
  }
}
