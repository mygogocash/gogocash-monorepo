import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * #5816 / #5887 regression sweep: a typed email or phone must not be written
 * into the page address (`?search=`, `?q=`, router push/replace, Link href,
 * URLSearchParams sync) in `apps/admin`.
 *
 * After #5816 kept Find linked records' typed contact out of the address, the
 * classic header still linked to `/users?search=<typed>` and
 * `/users/mycashback?search=<typed>` (#5887 P-L4). This sweep fails when
 * production source rebuilds that leftover: interpolating a typed-search
 * variable into those query keys, or leaving `name="q"` / `name="search"` on
 * a Find-linked / top-bar search input so a pre-hydration GET can leak it.
 *
 * Exact IDs may still travel as `?search=<id>` / `?q=<id>` (see
 * `opsSearchIdHref`, `memberSearchHref`). API request URLs
 * (`GET /user?search=`) are out of scope — they are request logs, not the
 * page address.
 *
 * Known remaining (not auto-fixed here): classic Members / MyCashback rows
 * still put `user.email` into `/withdraw/<id>?name=` when there is no
 * username (#5887 L7). The legacy withdraw header that titles from `name`
 * alone is founder-locked; drop `name` only with that header fix.
 */

const ADMIN_SRC = resolve(process.cwd(), "src");

/** Variables that hold what the admin typed into a search / lookup box. */
const TYPED =
  String.raw`(?:searchQuery|rawQuery|typed(?:Search|Query)?|draft|query|search|q)\b`;

/**
 * Page-address builders that put a typed search into `?search=` / `?q=`
 * without `memberListSearchHref` / `linkedSearchHref`. API request URLs
 * (`params.set("search", …)` for `GET /user` etc.) are out of scope.
 */
const TYPED_IN_MEMBER_ADDRESS = [
  new RegExp(
    String.raw`(?:\`|"|')\/users\?search=\$\{(?:encodeURIComponent\()?\s*` +
      TYPED,
  ),
  new RegExp(
    String.raw`(?:\`|"|')\/users\/mycashback\?search=\$\{(?:encodeURIComponent\()?\s*` +
      TYPED,
  ),
  new RegExp(
    String.raw`(?:\`|"|')\/ops-search\?q=\$\{(?:encodeURIComponent\()?\s*` +
      TYPED,
  ),
] as const;

/**
 * A Find-linked / top-bar search input that still names itself `q` or
 * `search`, so a native GET before hydration can put the typed text in the
 * address (lesson: drop `name` when the form has no server action).
 */
const SEARCH_INPUT_NAME_ATTR =
  /<(?:input\b[^>]*\btype=["']search["'][^>]*\bname=["'](?:q|search)["']|FormField\b[^>]*\btype=["']search["'][^>]*\bname=["'](?:q|search)["'])/;

/**
 * Files that still open `/withdraw/<id>` with a `name` query that can fall
 * back to the member's email (#5887 L7). The legacy withdraw header that
 * titles from `name` alone is founder-locked; drop `name` only with that
 * header fix. Each entry must still match `putsEmailInWithdrawName` or the
 * allowlist is stale.
 */
const EMAIL_IN_WITHDRAW_NAME_ALLOWLIST: Record<string, string> = {
  "components/user/UsersTable.tsx":
    "classic Members row → /withdraw/<id>?name=email (#5887 L7)",
  "components/user/MyCashbackUsersTable.tsx":
    "classic MyCashback row → /withdraw/<id>?name=email (#5887 L7)",
};

/** True when the file pushes `/withdraw/…` and sources `name` from an email. */
function putsEmailInWithdrawName(code: string): boolean {
  if (!/router\.push\(\s*`\/withdraw\//.test(code)) return false;
  if (/name\s*:\s*[^\n]*\b(?:user\.email|u\.email)\b/.test(code)) return true;
  // MyCashback: `displayName = … || u.email` then `name: displayName`.
  return (
    /\bname\s*:\s*displayName\b/.test(code) &&
    /displayName\s*=[\s\S]{0,200}?\bu\.email\b/.test(code)
  );
}
function sourceFiles(dir: string, found: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (
        entry.name === "node_modules" ||
        entry.name === ".next" ||
        entry.name === "coverage"
      ) {
        continue;
      }
      sourceFiles(full, found);
    } else if (
      /\.tsx?$/.test(entry.name) &&
      !/\.(test|spec)\.tsx?$/.test(entry.name) &&
      !entry.name.endsWith(".d.ts")
    ) {
      found.push(full);
    }
  }
  return found;
}

function relOf(file: string): string {
  return relative(ADMIN_SRC, file).split(sep).join("/");
}

function typedAddressHits(code: string): string[] {
  const hits: string[] = [];
  for (const pattern of TYPED_IN_MEMBER_ADDRESS) {
    const match = code.match(pattern);
    if (match) hits.push(match[0].slice(0, 80));
  }
  if (SEARCH_INPUT_NAME_ATTR.test(code)) {
    hits.push('search input name="q"|"search"');
  }
  return hits;
}

const files = sourceFiles(ADMIN_SRC).map((file) => ({
  name: relOf(file),
  code: readFileSync(file, "utf8"),
}));

describe("typed email/phone stays out of the admin page address (#5816/#5887)", () => {
  it("finds the admin source tree", () => {
    expect(files.length).toBeGreaterThan(400);
  });

  it("no production file puts a typed search into /users?search=, /users/mycashback?search=, or /ops-search?q=, or leaves name=q on a search box", () => {
    const offenders = files
      .map(({ name, code }) => ({ name, hits: typedAddressHits(code) }))
      .filter(({ hits }) => hits.length > 0);
    expect(offenders).toEqual([]);
  });

  it("the sweep sees the pre-#5887 header leftovers and ignores an exact-ID href", () => {
    // Mutation evidence: the classic header patterns that #5887 removed.
    expect(
      typedAddressHits(
        "href={`/users?search=${encodeURIComponent(searchQuery)}`}",
      ),
    ).toHaveLength(1);
    expect(
      typedAddressHits(
        "href={`/users/mycashback?search=${encodeURIComponent(searchQuery.trim())}`}",
      ),
    ).toHaveLength(1);
    expect(
      typedAddressHits(
        "return `/users?search=${encodeURIComponent(search)}`;",
      ),
    ).toHaveLength(1);
    expect(
      typedAddressHits(
        "return `/users/mycashback?search=${encodeURIComponent(search)}`;",
      ),
    ).toHaveLength(1);
    expect(
      typedAddressHits(
        "return `/ops-search?q=${encodeURIComponent(query)}`;",
      ),
    ).toHaveLength(1);
    expect(
      typedAddressHits('<input type="search" name="q" value={draft} />'),
    ).toHaveLength(1);
    expect(
      typedAddressHits(
        '<FormField type="search" name="q" value={draft} />',
      ),
    ).toHaveLength(1);

    // Exact-ID builders that remain on main after #5887.
    expect(
      typedAddressHits(
        "return `/users?search=${encodeURIComponent(member._id)}`;",
      ),
    ).toEqual([]);
    expect(
      typedAddressHits(
        "return `/ops-search?q=${encodeURIComponent(id.trim())}`;",
      ),
    ).toEqual([]);
    expect(
      typedAddressHits(
        "return `/ops-search?q=${encodeURIComponent(userId.trim())}`;",
      ),
    ).toEqual([]);
    expect(
      typedAddressHits('return memberListSearchHref("/users", searchQuery);'),
    ).toEqual([]);
    expect(typedAddressHits("return linkedSearchHref(query);")).toEqual([]);
  });

  it("withdraw ?name=email leftovers stay on the allowlist until the locked header fix", () => {
    const remaining = files
      .filter(({ code }) => putsEmailInWithdrawName(code))
      .map(({ name }) => name)
      .sort();
    expect(remaining).toEqual(
      Object.keys(EMAIL_IN_WITHDRAW_NAME_ALLOWLIST).sort(),
    );
  });

  it("every allowlisted withdraw ?name=email file still needs its entry", () => {
    const stale = Object.keys(EMAIL_IN_WITHDRAW_NAME_ALLOWLIST).filter(
      (name) => {
        const file = files.find((f) => f.name === name);
        return !file || !putsEmailInWithdrawName(file.code);
      },
    );
    expect(stale).toEqual([]);
  });
});
