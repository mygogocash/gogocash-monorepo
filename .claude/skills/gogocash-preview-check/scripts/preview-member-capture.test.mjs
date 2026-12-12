import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const SCRIPT = fileURLToPath(new URL("./preview-member-capture.mjs", import.meta.url));

/**
 * Run the real script. Every case here is refused before the first network
 * request and before the keychain is read, so the tests need neither. The
 * member login is set to something that is not an email, and that check comes
 * before the network, the keychain and the browser: if an earlier refusal ever
 * regressed, the run would still stop there instead of signing in on the
 * preview. The one case that sets its own login runs behind a dead local proxy
 * instead.
 */
function run(args, env = {}, nodeArgs = []) {
  const result = spawnSync(process.execPath, [...nodeArgs, SCRIPT, ...args], {
    env: { PATH: process.env.PATH, PREVIEW_MEMBER_EMAIL: "not-an-email", ...env },
    encoding: "utf8",
    timeout: 30_000,
  });
  return { code: result.status, out: result.stdout, err: result.stderr };
}

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), "preview-member-capture-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/**
 * A module the run loads before the script (node --import). When the process
 * ends it writes the names still in its environment, so a test sees what the
 * script left behind, not only what it printed.
 */
function envProbe(dir) {
  const probe = join(dir, "env-probe.mjs");
  const report = join(dir, "env-left.json");
  writeFileSync(
    probe,
    `import { writeFileSync } from "node:fs";\n` +
      `process.on("exit", () => writeFileSync(${JSON.stringify(report)}, JSON.stringify(Object.keys(process.env))));\n`,
  );
  return { nodeArgs: ["--import", pathToFileURL(probe).href], left: () => JSON.parse(readFileSync(report, "utf8")) };
}

test("a run needs --out", () => {
  const { code, err } = run([]);
  assert.equal(code, 1);
  assert.match(err, /refused: --out <dir> is required/);
});

test("--out must be new or empty, and is never touched when it is refused", (t) => {
  const dir = scratch(t);
  const full = join(dir, "full");
  mkdirSync(full);
  writeFileSync(join(full, "old.png"), "x");
  const file = join(dir, "afile");
  writeFileSync(file, "x");

  assert.match(run(["--out", full]).err, /refused: --out already holds files/);
  assert.deepEqual(readdirSync(full), ["old.png"]);
  assert.match(run(["--out", file]).err, /refused: --out is not a directory this run can use/);
  assert.deepEqual(readdirSync(dir).sort(), ["afile", "full"]);
});

test("two pages that would write the same file are refused, case included, and nothing is created", (t) => {
  const dir = scratch(t);
  const out = join(dir, "shots");
  for (const pages of [
    ["/a-b", "/a/b"],
    ["/?q=A", "/?q=a"],
  ]) {
    const { code, err } = run(["--out", out, ...pages.flatMap((p) => ["--page", p])]);
    assert.equal(code, 1, pages.join(" "));
    assert.match(err, /refused: two --page values would write the same file/);
  }
  assert.equal(existsSync(out), false);
  assert.deepEqual(readdirSync(dir), []);
});

test("inherited debug and remote-browser settings are removed before anything runs", (t) => {
  const dir = scratch(t);
  const full = join(dir, "full");
  mkdirSync(full);
  writeFileSync(join(full, "old.png"), "x");
  const debugFile = join(dir, "playwright-debug.txt");
  const inherited = ["DEBUG", "DEBUG_FILE", "PWDEBUG", "PW_TEST_SENTINEL", "SELENIUM_REMOTE_URL"];
  const probe = envProbe(dir);

  const { code, out } = run(
    ["--out", full],
    {
      DEBUG: "pw:api",
      DEBUG_FILE: debugFile,
      PWDEBUG: "1",
      PW_TEST_SENTINEL: "1",
      SELENIUM_REMOTE_URL: "http://localhost:1",
    },
    probe.nodeArgs,
  );
  assert.equal(code, 1);
  const line = out.split("\n").find((l) => l.includes("removed inherited debug settings"));
  assert.ok(line, "the run did not say it removed the settings");
  for (const name of inherited) {
    assert.ok(line.includes(name), `${name} not reported`);
  }
  // names only: no value is printed
  assert.ok(!out.includes("pw:api") && !out.includes(debugFile) && !out.includes("localhost:1"));
  assert.equal(existsSync(debugFile), false);
  // Reporting a name is not removing it: the environment the run ended with
  // must hold none of them, and still hold what it was given otherwise.
  const left = probe.left();
  assert.ok(left.includes("PATH"), "the probe did not see the run's environment");
  for (const name of inherited) {
    assert.ok(!left.includes(name), `${name} was still set when the run ended`);
  }
});

test("a member login on a domain a real person could own is refused before the network and the keychain", (t) => {
  const dir = scratch(t);
  const out = join(dir, "shots");
  const { code, err } = run(["--out", out], {
    PREVIEW_MEMBER_EMAIL: ["member", "example.co"].join("@"),
    // If this refusal ever regressed, the next step's fetch would go to this
    // dead local proxy instead of the preview, and the keychain is read only
    // after that step passes.
    NODE_USE_ENV_PROXY: "1",
    HTTPS_PROXY: "http://127.0.0.1:9",
  });
  assert.equal(code, 1);
  assert.match(err, /refused: the member login must be on a reserved test domain/);
  assert.equal(existsSync(out), false);
});

test("a run with no inherited debug settings says nothing about them", (t) => {
  const dir = scratch(t);
  const full = join(dir, "full");
  mkdirSync(full);
  writeFileSync(join(full, "old.png"), "x");
  assert.ok(!run(["--out", full]).out.includes("removed inherited debug settings"));
});

test("the script starts Chrome and types into the sign-in form only through the guarded helpers", () => {
  // Its browser path needs the preview and the keychain, so it does not run
  // here. preview-member-lib.test.mjs proves the helpers in a real Chrome:
  // launchMemberBrowser's resolver refuses production, and typeOnPreview types
  // nothing off the preview origin. These pins keep the script on them.
  const source = readFileSync(SCRIPT, "utf8");
  assert.match(source, /= await launchMemberBrowser\(chromium\);/);
  assert.doesNotMatch(source, /\.launch\(/, "a browser started without the resolver rules");
  assert.match(source, /await typeOnPreview\(page, "input\[type=password\]", secret, "password"\);/);
  assert.match(source, /await typeOnPreview\(page, "input\[type=email\]", email, "member login"\);/);
  assert.doesNotMatch(source, /\.(fill|type|pressSequentially|insertText)\(/, "text typed without the origin check");
});
