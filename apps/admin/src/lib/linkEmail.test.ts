import { describe, expect, it } from "vitest";

import { linkEmail } from "./linkEmail";

/**
 * A reset or invite link is attacker-supplied, so the pages show its email
 * only when it is a plain address (#5109). The crafted rows come from the
 * post-merge security review of #5026. Each invisible character is built from
 * its code point, never written literally, so the file stays reviewable.
 */
const ch = (code: number) => String.fromCharCode(code);
const SENTENCE =
  "ops@gogocash.co. Your account is locked. Call +66 2 000 0000 to unlock";
const LONGEST = `${"a".repeat(64)}@${"b".repeat(186)}.co`;

describe("linkEmail", () => {
  it.each([
    ["a plain address", "admin@gogocash.co", "admin@gogocash.co"],
    [
      "dots, plus, percent, hyphen and underscore",
      "first.last+ops_1%x-y@mail.go-go.co",
      "first.last+ops_1%x-y@mail.go-go.co",
    ],
    ["capitals, as written", "Admin@GoGoCash.CO", "Admin@GoGoCash.CO"],
    ["surrounding spaces, trimmed", "  new@gogocash.co  ", "new@gogocash.co"],
    ["254 characters", LONGEST, LONGEST],
  ])("keeps %s", (_label, raw, expected) => {
    expect(linkEmail(raw)).toBe(expected);
  });

  it.each([
    ["plain spaces", SENTENCE],
    ["U+2800 blanks", SENTENCE.split(" ").join(ch(0x2800))],
    ["U+3164 fillers", SENTENCE.split(" ").join(ch(0x3164))],
    ["U+200B zero-width spaces", SENTENCE.split(" ").join(ch(0x200b))],
    ["a U+202E bidi override", `ops@${ch(0x202e)}oc.hsacogog`],
    ["markup", '<img src=x onerror="alert(1)">@x.co'],
    ["a line break inside", `ops@gogocash.co${ch(10)}Call`],
    ["a Cyrillic look-alike letter", `${ch(0x0430)}dmin@gogocash.co`],
    ["a fullwidth at sign", `admin${ch(0xff20)}gogocash.co`],
    ["255 characters", `${"a".repeat(64)}@${"b".repeat(187)}.co`],
    ["a 65-character local part", `${"a".repeat(65)}@gogocash.co`],
    ["no at sign", "admin.gogocash.co"],
    ["two at signs", "admin@ops@gogocash.co"],
    ["no dot in the domain", "admin@gogocash"],
    ["a trailing dot", "admin@gogocash.co."],
    ["an empty local part", "@gogocash.co"],
  ])("refuses %s", (_label, raw) => {
    expect(linkEmail(raw)).toBeNull();
  });

  it.each([null, undefined, "", "   "])("refuses %p", (raw) => {
    expect(linkEmail(raw)).toBeNull();
  });
});
