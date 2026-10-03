// Contract for scripts/solana-preview-env.mjs.
//
// A deployments/devnet.json record plus the operator's explicit thresholds
// become the mode-0600 KEY=VALUE block of every non-secret contract v0 §7.10
// name that scripts/railway-apply-secrets.sh stages on Railway preview. The
// fixture record below is fake but well formed: every key is sha256 of a
// label, and its ProgramData, vault and vault token-account addresses were
// derived from its fake program id (find_program_address, as in
// apps/api/src/withdraw/solana/solana-keys.ts). No key in this file is real.
// apps/api/src/withdraw/solana/solana-preview-env.contract.spec.ts loads a
// generated file into the API's real config loader.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { isStrictBase58 } from "./solana-preview-env.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const generator = resolve(repoRoot, "scripts/solana-preview-env.mjs");
const converter = resolve(repoRoot, "scripts/solana-keypair-to-env.mjs");
const applyScript = resolve(repoRoot, "scripts/railway-apply-secrets.sh");
// A deployments/devnet.json record, in deploymentRecordToJson's key order.
const fixture = {
  schema: 1,
  cluster: "devnet",
  genesisHash: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
  programId: "C2e5XSUXqN1vsStAFeVCnkJRfdHeZEPLZpMzhe7uPWAT",
  programDataAddress: "AZP8CoCYxDxxhyWczJLkA9gyHQV48RgRkrwjzRX6FSJU",
  upgradeAuthority: "WzCVzmTMbi3BoVVrbqytSS5RAnSoyk7RBFhtw6dGtEm",
  loader: "BPFLoaderUpgradeab1e11111111111111111111111",
  deploySlot: "412345678",
  programHash:
    "b5cc668b5aba475aef788f98aa7a88f9ca555ee99c6d930ab8c2035c6e18f87a",
  soSha256: "28efe79543e7a2027ad500034dd76043e87ca7965b9b77d155a4cb939e19811e",
  source: {
    repository: "mygogocash/gogocash-public",
    commit: "e97f2626a27d922923fdaf80ab134c8237dcacf3",
    tag: "v0.1.0",
  },
  vaults: [
    {
      name: "usdc",
      mint: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
      vault: "7YfQfxJA3Pkh1DcPnANaSDyubTkkTQf3fe2PfgP2J62z",
      vaultBump: 254,
      vaultTokenAccount: "8bQw9rZZSipiV5w48tvmiwDbxzoMNVJk36Rkx1Jo1JSt",
      admin: "DDhpodiQpXc5LSMvnBiCwpQm232XUXJtyE66dUqPhJzX",
      guardian: "CV5ZNgux71v7jBchvMVwyVbUJZ4YqznZa32abhdcr6Kr",
      claimAuthority: "78zuo53NocEGMYGXoR8LCXiiMbKzEv6so9bByQh1P5Yv",
      maxPerClaim: "5000000",
      maxPerDay: "20000000",
      initializeSignature:
        "51Vh5jw9p1JaJugLWcAdXgoeBjc5EV4keNGaFvRbDjvRB7tmxTJkZDPRuc4TwkAGAGg33rS7aCN1wLsYFbRUtjpP",
    },
    {
      name: "demo",
      mint: "3UH4vuWHRVXekkME3odsU9coYmcAYqrd8BWQ5qJTdTuC",
      vault: "7Ar2PK5QhgjFYmAMT1XzzdKnZNZs8RV4nLZXjeLe8auJ",
      vaultBump: 253,
      vaultTokenAccount: "BmyGN7bERupznagEvuXx5fiZpvCHUyM25bf3xTyv9wPm",
      admin: "DDhpodiQpXc5LSMvnBiCwpQm232XUXJtyE66dUqPhJzX",
      guardian: "CV5ZNgux71v7jBchvMVwyVbUJZ4YqznZa32abhdcr6Kr",
      claimAuthority: "CXNPsrgCkdMatVG2kKYzzKqCvzUxNdA1PvvPM6VK6YzE",
      maxPerClaim: "5000000",
      maxPerDay: "20000000",
      initializeSignature: null,
    },
  ],
};
const usdcVault = fixture.vaults.find((vault) => vault.name === "usdc");
const demoVault = fixture.vaults.find((vault) => vault.name === "demo");

const DEVNET_USDC_MINT = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
const FEE_PAYER = "Gy1keV3MLZ48kSKRbCpahLcrroP1gSBmPUSrwTVdP9iE";
// Distinctive values, so a leak into the printed output is unambiguous.
const THRESHOLDS = {
  "--fee-floor-minor": "137911",
  "--ata-fee-minor": "246813",
  "--vault-low-atomic": "7300001",
  "--fee-payer-min-lamports": "51234567",
};

const EXPECTED_NAMES = [
  "SOLANA_WITHDRAW_ENABLED",
  "SOLANA_WITHDRAW_REQUESTS_ENABLED",
  "SOLANA_WITHDRAW_SENDER_ENABLED",
  "SOLANA_WITHDRAW_RECONCILER_ENABLED",
  "SOLANA_CLUSTER",
  "SOLANA_PROGRAM_ID",
  "SOLANA_USDC_MINT",
  "SOLANA_CLAIM_AUTHORITY_PUBKEY",
  "SOLANA_FEE_PAYER_PUBKEY",
  "SOLANA_SIWS_DOMAIN",
  "SOLANA_SIWS_URI",
  "SOLANA_PROGRAM_UPGRADE_AUTHORITY",
  "SOLANA_PROGRAM_DEPLOY_SLOT",
  "SOLANA_RPC_PROVIDER_LABEL",
  "SOLANA_WITHDRAW_PILOT_APPROVED",
  "SOLANA_WITHDRAW_MIN_PAYOUT_ATOMIC",
  "SOLANA_WITHDRAW_MAX_PAYOUT_ATOMIC",
  "SOLANA_WITHDRAW_MAX_CLAIMS_PER_DAY",
  "SOLANA_WITHDRAW_MAX_ATOMIC_PER_DAY",
  "SOLANA_WITHDRAW_FEE_FLOOR_MINOR",
  "SOLANA_WITHDRAW_ATA_FEE_MINOR",
  "SOLANA_WITHDRAW_FX_SPREAD_BPS",
  "SOLANA_WITHDRAW_FX_MAX_AGE_SECONDS",
  "SOLANA_WITHDRAW_FX_MIN_E8",
  "SOLANA_WITHDRAW_FX_MAX_E8",
  "SOLANA_WITHDRAW_PRIORITY_FEE_CAP_MICROLAMPORTS",
  "SOLANA_WITHDRAW_VAULT_LOW_ATOMIC",
  "SOLANA_WITHDRAW_FEE_PAYER_MIN_LAMPORTS",
];
const BLANK_NAMES = [
  "SOLANA_WITHDRAW_ENABLED",
  "SOLANA_WITHDRAW_REQUESTS_ENABLED",
  "SOLANA_WITHDRAW_SENDER_ENABLED",
  "SOLANA_WITHDRAW_RECONCILER_ENABLED",
  "SOLANA_WITHDRAW_PILOT_APPROVED",
];
const SECRET_NAMES = [
  "SOLANA_RPC_URL",
  "SOLANA_CLAIM_AUTHORITY_KEYPAIR",
  "SOLANA_FEE_PAYER_KEYPAIR",
];

// A git hook (pre-push runs this suite) can export these and point every git
// call at the monorepo instead of the scratch repository under test.
const ambientGitVariables = [
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_CONFIG",
  "GIT_CONFIG_PARAMETERS",
  "GIT_CONFIG_COUNT",
  "GIT_OBJECT_DIRECTORY",
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_IMPLICIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_PREFIX",
  "GIT_COMMON_DIR",
  "GIT_QUARANTINE_PATH",
];

function isolatedEnv(extra = {}) {
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_SYSTEM: "/dev/null",
    ...extra,
  };
  for (const variable of ambientGitVariables) delete env[variable];
  return env;
}

const roots = [];
function scratch() {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "solana-preview-env-"));
  roots.push(dir);
  return dir;
}

test.after(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

function mode(file) {
  return statSync(file).mode & 0o777;
}

/** A deployment record file: the fixture, optionally edited. */
function recordFile(dir, edit = (record) => record) {
  const file = join(dir, "devnet.json");
  writeFileSync(file, JSON.stringify(edit(structuredClone(fixture))));
  return file;
}

function baseArgs(deployment, overrides = {}) {
  const options = {
    "--deployment": deployment,
    "--claim-authority-pubkey": usdcVault.claimAuthority,
    "--fee-payer-pubkey": FEE_PAYER,
    ...THRESHOLDS,
    ...overrides,
  };
  return Object.entries(options)
    .filter(([, value]) => value !== undefined)
    .flat();
}

function runGenerator(args, env = isolatedEnv()) {
  const result = spawnSync(process.execPath, [generator, ...args], {
    cwd: repoRoot,
    encoding: "utf8",
    env,
  });
  return { ...result, output: `${result.stdout}${result.stderr}` };
}

/** KEY=VALUE pairs as railway-apply-secrets.sh reads them (comments skipped). */
function parseEnvFile(text) {
  return text
    .split("\n")
    .filter((line) => line !== "" && !line.startsWith("#"))
    .map((line) => {
      const index = line.indexOf("=");
      return [line.slice(0, index), line.slice(index + 1)];
    });
}

function dryRunApply(envFile) {
  // --dry-run never calls the railway CLI: no credentials, no network.
  const apply = spawnSync("bash", [applyScript, "--dry-run"], {
    cwd: repoRoot,
    encoding: "utf8",
    env: { ...process.env, ENV_FILE: envFile, RAILWAY_ENVIRONMENT: "preview" },
  });
  return { ...apply, output: `${apply.stdout}${apply.stderr}` };
}

function throwawayKeypair() {
  const { privateKey } = generateKeyPairSync("ed25519");
  const jwk = privateKey.export({ format: "jwk" });
  return [
    ...Buffer.from(jwk.d, "base64url"),
    ...Buffer.from(jwk.x, "base64url"),
  ];
}

function assertRefused(result, pattern) {
  assert.equal(result.status, 2, result.output);
  assert.match(result.stderr, pattern);
  assert.equal(result.stdout, "");
}

// ── pure helpers ────────────────────────────────────────────────────────────

test("isStrictBase58 applies the four §5.4 rules", () => {
  assert.equal(isStrictBase58(DEVNET_USDC_MINT, 32), true);
  assert.equal(isStrictBase58("11111111111111111111111111111111", 32), true);
  assert.equal(isStrictBase58("1111111111111111111111111111111", 32), false);
  // Rule 1: the alphabet excludes 0, O, I and l; nothing is trimmed.
  assert.equal(isStrictBase58(`0${DEVNET_USDC_MINT.slice(1)}`, 32), false);
  assert.equal(isStrictBase58(`${DEVNET_USDC_MINT} `, 32), false);
  // Rule 3: a decoded length other than 32 bytes.
  assert.equal(isStrictBase58(usdcVault.initializeSignature, 32), false);
  assert.equal(isStrictBase58(usdcVault.initializeSignature, 64), true);
  // Rule 4: 44 chars that decode past 32 bytes never re-encode.
  assert.equal(isStrictBase58("z".repeat(44), 32), false);
  assert.equal(isStrictBase58(undefined, 32), false);
});

// ── happy path ──────────────────────────────────────────────────────────────

test("writes every non-secret §7.10 name once, at mode 0600, and prints only names and the path", () => {
  const dir = scratch();
  const out = join(dir, ".env.railway.preview");
  const result = runGenerator([
    ...baseArgs(recordFile(dir)),
    "--out",
    out,
    "--lane",
    "preview",
  ]);

  assert.equal(result.status, 0, result.output);
  assert.equal(mode(out), 0o600);
  const text = readFileSync(out, "utf8");
  assert.ok(text.startsWith("GOGOCASH_RAILWAY_LANE=preview\n"));
  assert.ok(text.endsWith("\n"));
  const pairs = parseEnvFile(text);
  assert.deepEqual(pairs.shift(), ["GOGOCASH_RAILWAY_LANE", "preview"]);
  assert.deepEqual(
    pairs.map(([name]) => name),
    EXPECTED_NAMES,
  );
  assert.deepEqual(Object.fromEntries(pairs), {
    SOLANA_WITHDRAW_ENABLED: "",
    SOLANA_WITHDRAW_REQUESTS_ENABLED: "",
    SOLANA_WITHDRAW_SENDER_ENABLED: "",
    SOLANA_WITHDRAW_RECONCILER_ENABLED: "",
    SOLANA_CLUSTER: "devnet",
    SOLANA_PROGRAM_ID: fixture.programId,
    SOLANA_USDC_MINT: DEVNET_USDC_MINT,
    SOLANA_CLAIM_AUTHORITY_PUBKEY: usdcVault.claimAuthority,
    SOLANA_FEE_PAYER_PUBKEY: FEE_PAYER,
    SOLANA_SIWS_DOMAIN: "app-staging.gogocash.co",
    SOLANA_SIWS_URI: "https://app-staging.gogocash.co",
    SOLANA_PROGRAM_UPGRADE_AUTHORITY: fixture.upgradeAuthority,
    SOLANA_PROGRAM_DEPLOY_SLOT: fixture.deploySlot,
    SOLANA_RPC_PROVIDER_LABEL: "devnet-public",
    SOLANA_WITHDRAW_PILOT_APPROVED: "",
    SOLANA_WITHDRAW_MIN_PAYOUT_ATOMIC: "1000000",
    SOLANA_WITHDRAW_MAX_PAYOUT_ATOMIC: "5000000",
    SOLANA_WITHDRAW_MAX_CLAIMS_PER_DAY: "3",
    SOLANA_WITHDRAW_MAX_ATOMIC_PER_DAY: "20000000",
    SOLANA_WITHDRAW_FEE_FLOOR_MINOR: THRESHOLDS["--fee-floor-minor"],
    SOLANA_WITHDRAW_ATA_FEE_MINOR: THRESHOLDS["--ata-fee-minor"],
    SOLANA_WITHDRAW_FX_SPREAD_BPS: "0",
    SOLANA_WITHDRAW_FX_MAX_AGE_SECONDS: "93600",
    SOLANA_WITHDRAW_FX_MIN_E8: "2500000000",
    SOLANA_WITHDRAW_FX_MAX_E8: "4500000000",
    SOLANA_WITHDRAW_PRIORITY_FEE_CAP_MICROLAMPORTS: "100000",
    SOLANA_WITHDRAW_VAULT_LOW_ATOMIC: THRESHOLDS["--vault-low-atomic"],
    SOLANA_WITHDRAW_FEE_PAYER_MIN_LAMPORTS:
      THRESHOLDS["--fee-payer-min-lamports"],
  });
  // Never a secret, and never the local-only switch.
  for (const name of [...SECRET_NAMES, "SOLANA_WITHDRAW_LOCAL_DEVNET"]) {
    assert.doesNotMatch(text, new RegExp(`^${name}=`, "m"));
  }

  for (const name of EXPECTED_NAMES)
    assert.match(result.stdout, new RegExp(`\\b${name}\\b`));
  assert.match(result.stdout, new RegExp(out.replaceAll(".", "\\.")));
  for (const value of [
    fixture.programId,
    fixture.upgradeAuthority,
    fixture.deploySlot,
    DEVNET_USDC_MINT,
    usdcVault.claimAuthority,
    FEE_PAYER,
    "app-staging",
    ...Object.values(THRESHOLDS),
  ]) {
    assert.ok(
      !result.output.includes(value),
      "output must never print a value",
    );
  }
});

test("railway-apply-secrets.sh stages every value on gogocash-api-preview and skips the blanks", () => {
  const dir = scratch();
  const out = join(dir, ".env.railway.preview");
  const result = runGenerator([
    ...baseArgs(recordFile(dir)),
    "--out",
    out,
    "--lane",
    "preview",
  ]);
  assert.equal(result.status, 0, result.output);

  const apply = dryRunApply(out);
  assert.equal(apply.status, 0, apply.output);
  assert.doesNotMatch(apply.output, /unmanaged/);
  for (const name of EXPECTED_NAMES) {
    const verb = BLANK_NAMES.includes(name) ? "skip" : "set";
    assert.match(
      apply.output,
      new RegExp(`^${verb}\\s+${name} -> gogocash-api-preview`, "m"),
      name,
    );
  }
});

test("--vault selects by name or mint, and the defaulted names take explicit overrides", () => {
  const dir = scratch();
  const deployment = recordFile(dir);
  const byName = join(dir, "by-name.env");
  const byMint = join(dir, "by-mint.env");

  const first = runGenerator([
    ...baseArgs(deployment, {
      "--vault": "usdc",
      "--rpc-provider-label": "helius-devnet",
      "--max-claims-per-day": "5",
      "--fx-spread-bps": "25",
      "--min-payout-atomic": "5000000",
    }),
    "--out",
    byName,
  ]);
  const second = runGenerator([
    ...baseArgs(deployment, { "--vault": DEVNET_USDC_MINT }),
    "--out",
    byMint,
  ]);

  assert.equal(first.status, 0, first.output);
  assert.equal(second.status, 0, second.output);
  const named = Object.fromEntries(parseEnvFile(readFileSync(byName, "utf8")));
  assert.equal(named.SOLANA_USDC_MINT, DEVNET_USDC_MINT);
  assert.equal(named.SOLANA_RPC_PROVIDER_LABEL, "helius-devnet");
  assert.equal(named.SOLANA_WITHDRAW_MAX_CLAIMS_PER_DAY, "5");
  assert.equal(named.SOLANA_WITHDRAW_FX_SPREAD_BPS, "25");
  assert.equal(named.SOLANA_WITHDRAW_MIN_PAYOUT_ATOMIC, "5000000");
  assert.equal(
    Object.fromEntries(parseEnvFile(readFileSync(byMint, "utf8")))
      .SOLANA_USDC_MINT,
    DEVNET_USDC_MINT,
  );
  // Without --lane the file cannot be applied; the generator says so.
  assert.match(first.stdout, /no GOGOCASH_RAILWAY_LANE marker/);
  assert.doesNotMatch(readFileSync(byName, "utf8"), /GOGOCASH_RAILWAY_LANE/);
});

test("the fee payer may be the claim authority (§3.3.2)", () => {
  const dir = scratch();
  const out = join(dir, "same.env");
  const result = runGenerator([
    ...baseArgs(recordFile(dir), {
      "--fee-payer-pubkey": usdcVault.claimAuthority,
    }),
    "--out",
    out,
  ]);
  assert.equal(result.status, 0, result.output);
});

// ── refusals: inputs ────────────────────────────────────────────────────────

test("a missing required input is refused by name, and nothing is written", () => {
  const dir = scratch();
  const deployment = recordFile(dir);
  const out = join(dir, "out.env");

  const noThresholds = runGenerator([
    "--deployment",
    deployment,
    "--claim-authority-pubkey",
    usdcVault.claimAuthority,
    "--fee-payer-pubkey",
    FEE_PAYER,
    "--fee-floor-minor",
    "1",
    "--out",
    out,
  ]);
  assertRefused(
    noThresholds,
    /missing required option\(s\): --ata-fee-minor, --vault-low-atomic, --fee-payer-min-lamports\. The money thresholds have no safe default/,
  );

  for (const flag of [
    "--deployment",
    "--claim-authority-pubkey",
    "--fee-payer-pubkey",
    "--fee-floor-minor",
  ]) {
    const result = runGenerator([
      ...baseArgs(deployment, { [flag]: undefined }),
      "--out",
      out,
    ]);
    assertRefused(
      result,
      new RegExp(`missing required option\\(s\\): ${flag}\\.`),
    );
  }
  assertRefused(
    runGenerator(baseArgs(deployment)),
    /missing required option\(s\): --out\./,
  );
  assertRefused(
    runGenerator([...baseArgs(deployment), "--out", out, "--fee-floor"]),
    /unknown option --fee-floor\./,
  );
  assertRefused(
    runGenerator([...baseArgs(deployment), "--out", out, "--vault"]),
    /--vault needs a value\./,
  );
  assertRefused(
    runGenerator([
      ...baseArgs(deployment),
      "--out",
      out,
      "--ata-fee-minor",
      "2",
    ]),
    /--ata-fee-minor was given twice\./,
  );
  assert.equal(existsSync(out), false);
});

test("the demo-mint vault is refused, by name, by mint or as the only vault", () => {
  const dir = scratch();
  const deployment = recordFile(dir);
  const out = join(dir, "out.env");

  for (const selector of ["demo", demoVault.mint]) {
    const result = runGenerator([
      ...baseArgs(deployment, {
        "--vault": selector,
        "--claim-authority-pubkey": demoVault.claimAuthority,
      }),
      "--out",
      out,
    ]);
    assertRefused(
      result,
      /not on the devnet USDC mint \(§2\.3\)\. The demo-mint vault/,
    );
  }

  const demoOnly = recordFile(scratch(), (record) => ({
    ...record,
    vaults: record.vaults.filter((vault) => vault.name === "demo"),
  }));
  assertRefused(
    runGenerator([...baseArgs(demoOnly), "--out", out]),
    /no vault on the devnet USDC mint/,
  );
  assertRefused(
    runGenerator([
      ...baseArgs(deployment, { "--vault": "usdc2" }),
      "--out",
      out,
    ]),
    /--vault matches no vault/,
  );
  assert.equal(existsSync(out), false);
});

test("a key that is not strict 32-byte base58 is refused without being printed", () => {
  const dir = scratch();
  const deployment = recordFile(dir);
  const out = join(dir, "out.env");
  const valid = usdcVault.claimAuthority;

  for (const [flag, bad] of [
    ["--claim-authority-pubkey", `0${valid.slice(1)}`],
    ["--claim-authority-pubkey", `${valid} `],
    ["--claim-authority-pubkey", valid.toLowerCase()],
    ["--fee-payer-pubkey", usdcVault.initializeSignature],
    ["--fee-payer-pubkey", "z".repeat(44)],
    ["--fee-payer-pubkey", "1111111111111111111111111111111"],
  ]) {
    const result = runGenerator([
      ...baseArgs(deployment, { [flag]: bad }),
      "--out",
      out,
    ]);
    assertRefused(
      result,
      new RegExp(
        `${flag} is not a strict base58 32-byte public key \\(§5\\.4\\)`,
      ),
    );
    assert.ok(!result.output.includes(bad.trim()), "refusals never echo a key");
  }

  const badRecord = recordFile(scratch(), (record) => ({
    ...record,
    programId: `${record.programId.slice(0, -1)}0`,
  }));
  assertRefused(
    runGenerator([...baseArgs(badRecord), "--out", out]),
    /deployments\/devnet\.json\.programId must be a strict base58 32-byte address/,
  );
  assert.equal(existsSync(out), false);
});

test("a mainnet record is refused: preview attests devnet only (§7.7)", () => {
  const out = join(scratch(), "out.env");
  const mainnet = recordFile(scratch(), (record) => ({
    ...record,
    cluster: "mainnet",
    genesisHash: "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
  }));
  assertRefused(
    runGenerator([...baseArgs(mainnet), "--out", out]),
    /the --deployment record is for mainnet; Railway preview attests devnet only \(contract §7\.7\)/,
  );
  assertRefused(
    runGenerator([
      ...baseArgs(recordFile(scratch())),
      "--out",
      out,
      "--lane",
      "production",
    ]),
    /--lane must be preview/,
  );
  assert.equal(existsSync(out), false);
});

test("a record that is not a devnet deployment of a real program is refused", () => {
  const out = join(scratch(), "out.env");
  for (const [edit, pattern] of [
    [
      (record) => ({ ...record, genesisHash: "x" }),
      /genesisHash must be the devnet genesis hash/,
    ],
    [
      (record) => ({
        ...record,
        programId: "HWNF2cvXybfAjLbw2pydi7sNFmTfYBjpEWNtY3BJfCje",
      }),
      /programId is the v0 placeholder/,
    ],
    [(record) => ({ ...record, extra: 1 }), /has an unknown key "extra"/],
    [
      (record) => {
        delete record.deploySlot;
        return record;
      },
      /is missing key "deploySlot"/,
    ],
    [
      (record) => ({ ...record, deploySlot: "0412" }),
      /deploySlot must be a decimal slot string/,
    ],
    [
      (record) => ({ ...record, loader: record.programId }),
      /loader must be the loader-v3 address/,
    ],
    [
      (record) => ({ ...record, vaults: [] }),
      /vaults must be a non-empty JSON array/,
    ],
    [
      (record) => ({
        ...record,
        vaults: [
          record.vaults[0],
          { ...record.vaults[1], mint: DEVNET_USDC_MINT },
        ],
      }),
      /vaults repeats a vault mint/,
    ],
    [
      (record) => ({
        ...record,
        vaults: [{ ...record.vaults[0], maxPerDay: "-1" }],
      }),
      /maxPerDay must be a u64 decimal string above zero/,
    ],
  ]) {
    assertRefused(
      runGenerator([...baseArgs(recordFile(scratch(), edit)), "--out", out]),
      pattern,
    );
  }

  const unreadable = runGenerator([
    ...baseArgs(join(scratch(), "missing.json")),
    "--out",
    out,
  ]);
  assertRefused(unreadable, /cannot read the --deployment file \(ENOENT\)/);
  const notJson = join(scratch(), "devnet.json");
  writeFileSync(notJson, "{not json");
  assertRefused(
    runGenerator([...baseArgs(notJson), "--out", out]),
    /the --deployment file is not valid JSON\./,
  );
  assert.equal(existsSync(out), false);
});

test("the claim key must be the vault's own and separate from the vault roles (§7.7)", () => {
  const dir = scratch();
  const deployment = recordFile(dir);
  const out = join(dir, "out.env");

  assertRefused(
    runGenerator([
      ...baseArgs(deployment, { "--claim-authority-pubkey": FEE_PAYER }),
      "--out",
      out,
    ]),
    /--claim-authority-pubkey is not the claim authority of the selected vault/,
  );
  for (const [flag, role, pattern] of [
    ["--fee-payer-pubkey", usdcVault.admin, /the vault admin/],
    ["--fee-payer-pubkey", usdcVault.guardian, /the vault guardian/],
    [
      "--fee-payer-pubkey",
      fixture.upgradeAuthority,
      /the program upgrade authority/,
    ],
    ["--claim-authority-pubkey", usdcVault.admin, /the vault admin/],
  ]) {
    assertRefused(
      runGenerator([...baseArgs(deployment, { [flag]: role }), "--out", out]),
      new RegExp(
        `${flag} must differ from ${pattern.source} \\(contract §7\\.7 key separation\\)`,
      ),
    );
  }
  assertRefused(
    runGenerator([
      ...baseArgs(deployment, {
        "--fee-payer-pubkey": "11111111111111111111111111111111",
      }),
      "--out",
      out,
    ]),
    /--fee-payer-pubkey must not be the default public key/,
  );

  const shared = recordFile(scratch(), (record) => ({
    ...record,
    vaults: [
      record.vaults[0],
      { ...record.vaults[1], claimAuthority: record.vaults[0].claimAuthority },
    ],
  }));
  assertRefused(
    runGenerator([...baseArgs(shared), "--out", out]),
    /one claim key per vault/,
  );
  assert.equal(existsSync(out), false);
});

test("numbers follow the API loader's grammar and ranges", () => {
  const dir = scratch();
  const deployment = recordFile(dir);
  const out = join(dir, "out.env");

  for (const [flag, bad, pattern] of [
    ["--fee-floor-minor", "01", /--fee-floor-minor must be a u64 decimal/],
    [
      "--fee-floor-minor",
      "-1",
      /--fee-floor-minor needs a value|--fee-floor-minor must be/,
    ],
    ["--ata-fee-minor", "1.5", /--ata-fee-minor must be a u64 decimal/],
    [
      "--vault-low-atomic",
      "18446744073709551616",
      /--vault-low-atomic must be a u64 decimal/,
    ],
    [
      "--fee-payer-min-lamports",
      " 5",
      /--fee-payer-min-lamports must be a u64 decimal/,
    ],
    [
      "--min-payout-atomic",
      "0",
      /--min-payout-atomic must be a u64 decimal of at least 1/,
    ],
    [
      "--max-claims-per-day",
      "0",
      /--max-claims-per-day must be an integer from 1 to 1000/,
    ],
    [
      "--max-claims-per-day",
      "1001",
      /--max-claims-per-day must be an integer from 1 to 1000/,
    ],
    [
      "--fx-spread-bps",
      "10001",
      /--fx-spread-bps must be an integer from 0 to 10000/,
    ],
    [
      "--fx-max-age-seconds",
      "0",
      /--fx-max-age-seconds must be an integer from 1 to 100000000/,
    ],
    [
      "--rpc-provider-label",
      "has space",
      /--rpc-provider-label must be 1 to 64/,
    ],
    [
      "--min-payout-atomic",
      "5000001",
      /--min-payout-atomic must not exceed --max-payout-atomic/,
    ],
    ["--fx-max-e8", "2499999999", /--fx-min-e8 must not exceed --fx-max-e8/],
  ]) {
    const result = runGenerator([
      ...baseArgs(deployment, { [flag]: bad }),
      "--out",
      out,
    ]);
    assertRefused(result, pattern);
  }
  // Zero is a valid threshold to the loader (u64 from 0).
  const zero = runGenerator([
    ...baseArgs(deployment, {
      "--fee-floor-minor": "0",
      "--priority-fee-cap-microlamports": "0",
    }),
    "--out",
    out,
  ]);
  assert.equal(zero.status, 0, zero.output);
});

// ── refusals: the output file ───────────────────────────────────────────────

test("refuses to overwrite without --force; --force replaces the file at mode 0600", () => {
  const dir = scratch();
  const deployment = recordFile(dir);
  const out = join(dir, ".env.railway.preview");
  writeFileSync(out, "KEEP=me\n", { mode: 0o644 });

  const refused = runGenerator([...baseArgs(deployment), "--out", out]);
  assertRefused(
    refused,
    /already exists; pass --force to replace it or --append/,
  );
  assert.equal(readFileSync(out, "utf8"), "KEEP=me\n");
  assert.deepEqual(readdirSync(dir).sort(), [
    ".env.railway.preview",
    "devnet.json",
  ]);

  const forced = runGenerator([
    ...baseArgs(deployment),
    "--out",
    out,
    "--force",
  ]);
  assert.equal(forced.status, 0, forced.output);
  assert.equal(mode(out), 0o600);
  assert.doesNotMatch(readFileSync(out, "utf8"), /KEEP=me/);
  assertRefused(
    runGenerator([
      ...baseArgs(deployment),
      "--out",
      out,
      "--force",
      "--append",
    ]),
    /--force and --append cannot be combined/,
  );
  assertRefused(
    runGenerator([
      ...baseArgs(deployment),
      "--out",
      join(dir, "missing", "x.env"),
    ]),
    /the --out directory does not exist/,
  );
});

test("refuses an output path inside a git worktree unless git-ignored", () => {
  const repo = scratch();
  execFileSync("git", ["init", "-q", repo], { env: isolatedEnv() });
  writeFileSync(join(repo, ".gitignore"), ".env.*\n");
  mkdirSync(join(repo, "nested"));
  const deployment = recordFile(scratch());

  for (const tracked of [
    join(repo, "solana.env"),
    join(repo, "nested", "preview.env"),
  ]) {
    const result = runGenerator([...baseArgs(deployment), "--out", tracked]);
    assertRefused(result, /git worktree and not git-ignored/);
    assert.ok(!result.stderr.includes(tracked), "refusals never quote --out");
    assert.equal(existsSync(tracked), false);
  }

  const ignored = join(repo, "nested", ".env.railway.preview");
  const accepted = runGenerator([...baseArgs(deployment), "--out", ignored]);
  assert.equal(accepted.status, 0, accepted.output);
  assert.equal(mode(ignored), 0o600);
});

// ── --append ────────────────────────────────────────────────────────────────

test("--append after solana-keypair-to-env.mjs keeps every line, and the apply dry run stages keys and settings", () => {
  const dir = scratch();
  const out = join(dir, ".env.railway.preview");
  const claimFile = join(dir, "claim.json");
  const feePayerFile = join(dir, "fee-payer.json");
  writeFileSync(claimFile, JSON.stringify(throwawayKeypair()), { mode: 0o600 });
  writeFileSync(feePayerFile, JSON.stringify(throwawayKeypair()), {
    mode: 0o600,
  });

  for (const args of [
    [
      "--name",
      "SOLANA_CLAIM_AUTHORITY_KEYPAIR",
      "--in",
      claimFile,
      "--out",
      out,
      "--lane",
      "preview",
    ],
    [
      "--name",
      "SOLANA_FEE_PAYER_KEYPAIR",
      "--in",
      feePayerFile,
      "--out",
      out,
      "--append",
    ],
  ]) {
    const result = spawnSync(process.execPath, [converter, ...args], {
      cwd: repoRoot,
      encoding: "utf8",
      env: isolatedEnv(),
    });
    assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  }
  const before = readFileSync(out, "utf8");

  const result = runGenerator([
    ...baseArgs(recordFile(dir)),
    "--out",
    out,
    "--append",
  ]);

  assert.equal(result.status, 0, result.output);
  assert.doesNotMatch(result.stdout, /no GOGOCASH_RAILWAY_LANE marker/);
  const after = readFileSync(out, "utf8");
  assert.ok(after.startsWith(before), "every existing line is kept, in place");
  assert.equal(mode(out), 0o600);
  assert.deepEqual(
    parseEnvFile(after.slice(before.length)).map(([name]) => name),
    EXPECTED_NAMES,
  );

  const apply = dryRunApply(out);
  assert.equal(apply.status, 0, apply.output);
  for (const name of [
    "SOLANA_CLAIM_AUTHORITY_KEYPAIR",
    "SOLANA_FEE_PAYER_KEYPAIR",
    ...EXPECTED_NAMES.filter((name) => !BLANK_NAMES.includes(name)),
  ]) {
    assert.match(
      apply.output,
      new RegExp(`^set\\s+${name} -> gogocash-api-preview`, "m"),
      name,
    );
  }
});

test("--append fills blank template lines in place and adds a missing final newline", () => {
  const dir = scratch();
  const out = join(dir, ".env.railway.preview");
  writeFileSync(
    out,
    "GOGOCASH_RAILWAY_LANE=preview\nSOLANA_CLUSTER=\nOTHER_COMMENTED=\n# note\nSOLANA_WITHDRAW_ENABLED=",
  );

  const result = runGenerator([
    ...baseArgs(recordFile(dir)),
    "--out",
    out,
    "--append",
  ]);

  assert.equal(result.status, 0, result.output);
  const lines = readFileSync(out, "utf8").split("\n");
  assert.deepEqual(lines.slice(0, 5), [
    "GOGOCASH_RAILWAY_LANE=preview",
    "SOLANA_CLUSTER=devnet",
    "OTHER_COMMENTED=",
    "# note",
    "SOLANA_WITHDRAW_ENABLED=",
  ]);
  const names = parseEnvFile(lines.join("\n")).map(([name]) => name);
  for (const name of EXPECTED_NAMES) {
    assert.equal(
      names.filter((candidate) => candidate === name).length,
      1,
      name,
    );
  }
  assert.equal(lines.at(-1), "");
});

test("--append never clobbers a value already in the file, and refuses a production file", () => {
  const dir = scratch();
  const deployment = recordFile(dir);
  const out = join(dir, ".env.railway.preview");
  const existing =
    "GOGOCASH_RAILWAY_LANE=preview\nSOLANA_WITHDRAW_ENABLED=true\nSOLANA_PROGRAM_ID=keep\n";
  writeFileSync(out, existing, { mode: 0o600 });

  const refused = runGenerator([
    ...baseArgs(deployment),
    "--out",
    out,
    "--append",
  ]);
  assertRefused(
    refused,
    /already sets SOLANA_WITHDRAW_ENABLED, SOLANA_PROGRAM_ID; nothing was changed/,
  );
  assert.equal(readFileSync(out, "utf8"), existing);

  writeFileSync(out, "SOLANA_CLUSTER=\nSOLANA_CLUSTER=\n");
  assertRefused(
    runGenerator([...baseArgs(deployment), "--out", out, "--append"]),
    /sets SOLANA_CLUSTER more than once/,
  );

  writeFileSync(out, "GOGOCASH_RAILWAY_LANE=production\n");
  assertRefused(
    runGenerator([...baseArgs(deployment), "--out", out, "--append"]),
    /production values file/,
  );
  assert.equal(readFileSync(out, "utf8"), "GOGOCASH_RAILWAY_LANE=production\n");

  assertRefused(
    runGenerator([
      ...baseArgs(deployment),
      "--out",
      out,
      "--append",
      "--lane",
      "preview",
    ]),
    /--lane cannot be combined with --append/,
  );
  assertRefused(
    runGenerator([
      ...baseArgs(deployment),
      "--out",
      join(dir, "absent.env"),
      "--append",
    ]),
    /does not exist; drop --append to create it/,
  );
});
