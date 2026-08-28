import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";
import {
  WEBMCP_CONFIRM_ACTION,
  WEBMCP_CONFIRM_BODY,
  WEBMCP_CONFIRM_CANCEL,
  WEBMCP_CONFIRM_MAX_CAP,
  WEBMCP_CONFIRM_TITLE,
} from "@mobile/webmcp/copy";

describe("WebMCP confirm sheet copy", () => {
  it("has Thai and Vietnamese overlay entries for every confirm string", () => {
    const strings = [
      WEBMCP_CONFIRM_TITLE,
      WEBMCP_CONFIRM_BODY,
      WEBMCP_CONFIRM_ACTION,
      WEBMCP_CONFIRM_CANCEL,
      WEBMCP_CONFIRM_MAX_CAP,
    ];
    for (const english of strings) {
      expect(translateCopy(english, "th")).not.toBe(english);
      expect(translateCopy(english, "vi")).not.toBe(english);
    }
  });
});
