import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

// /login must not statically pull in the Firebase social-auth module (and with
// it the Firebase JS SDK). The redirect-resume effect is the only place the
// screen needs it on mount, and it loads it with `await import()` like every
// other Firebase auth call here. The behaviour itself is exercised end to end
// by customer-auth-native-return.render.test.tsx through the same dynamic path.

const source = readFileSync(
  path.resolve(__dirname, "../screens/CustomerAuthScreen.tsx"),
  "utf8",
);

function staticImportSpecifiers(code: string): string[] {
  // `import ... from "x"` and bare `import "x"`, excluding `import type`.
  const pattern = /^import\s+(?!type\s)(?:[^'"]*?\sfrom\s+)?["']([^"']+)["'];?/gms;
  return [...code.matchAll(pattern)].map((match) => match[1]);
}

describe("CustomerAuthScreen Firebase import path", () => {
  const specifiers = staticImportSpecifiers(source);

  it("parses the screen's static imports (guards the matcher itself)", () => {
    expect(specifiers).toContain("expo-router");
    expect(specifiers).toContain("@mobile/auth/authSendErrorKind");
  });

  it("has no static import of firebaseSocialAuth or the Firebase SDK", () => {
    expect(specifiers).not.toContain("@mobile/auth/firebaseSocialAuth");
    expect(specifiers.filter((s) => s.startsWith("firebase/"))).toEqual([]);
  });

  it("loads completeFirebaseSocialRedirect with a dynamic import", () => {
    expect(source).toMatch(
      /const \{ completeFirebaseSocialRedirect \} = await import\(\s*"@mobile\/auth\/firebaseSocialAuth"\s*\)/,
    );
  });
});
