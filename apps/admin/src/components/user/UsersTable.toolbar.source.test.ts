import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const usersTable = readFileSync(
  resolve(process.cwd(), "src/components/user/UsersTable.tsx"),
  "utf8",
);
const myCashbackUsers = readFileSync(
  resolve(process.cwd(), "src/components/user/MyCashbackUsersTable.tsx"),
  "utf8",
);

describe("user list toolbars", () => {
  it("given Users and My Cashback toolbars > then they do not force an 80px gap that shoves filters off a phone", () => {
    expect(usersTable).not.toContain("gap-20");
    expect(myCashbackUsers).not.toContain("gap-20");
  });
});
