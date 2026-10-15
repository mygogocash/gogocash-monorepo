// The W1 S5 kit's only I/O module (design 2.8). Each default refuses under
// node --test, so a test that forgets to inject a fake fails loudly instead of
// reaching a real Keychain, database or Cloudflare account. Callers never print
// a child process's stdout or stderr. They report a code or an exit status.
import { execFileSync } from "node:child_process";

const underTest = () => process.env.NODE_TEST_CONTEXT !== undefined;

/**
 * The value of one generic-password Keychain item, with its trailing newline.
 * Exit 44 is "item not found". Any other failure reports its exit status only.
 */
export function keychain({ service, account }) {
  if (underTest()) throw new Error("refusing the real keychain under node --test; inject it");
  try {
    return execFileSync("/usr/bin/security", ["find-generic-password", "-s", service, "-a", account, "-w"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 30000,
    });
  } catch (error) {
    if (error !== null && typeof error === "object" && error.status === 44) {
      throw Object.assign(new Error("keychain item not found"), { code: "KEYCHAIN_NOT_FOUND" });
    }
    const status = error !== null && typeof error === "object" && error.status !== undefined ? error.status : "unknown";
    throw Object.assign(new Error(`keychain read failed (exit ${status})`), { code: "KEYCHAIN_FAILED" });
  }
}
