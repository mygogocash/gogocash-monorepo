#!/usr/bin/env node

/**
 * Writes the NON-SECRET Solana rail settings of Railway preview (contract v0
 * §7.10) as the KEY=VALUE lines scripts/railway-apply-secrets.sh reads, from
 * the deployments/devnet.json record the public repo's deploy workflow writes
 * (gogocash-public scripts/deploy-record.ts). Nothing is hand-typed, and every
 * §7.10 name the preview API reads is written exactly once.
 *
 * Secrets are never written here:
 * - SOLANA_CLAIM_AUTHORITY_KEYPAIR and SOLANA_FEE_PAYER_KEYPAIR come from
 *   scripts/solana-keypair-to-env.mjs;
 * - SOLANA_RPC_URL (it may carry a provider key) is set on the service by
 *   stdin: `railway variable set --stdin` (docs/railway-env-matrix.md).
 * SOLANA_WITHDRAW_LOCAL_DEVNET is local-only (§7.7) and unmanaged by the apply
 * script, so it is not written either.
 *
 * Values:
 * - SOLANA_CLUSTER=devnet, and the §4.4 preview SIWS row
 *   (app-staging.gogocash.co / https://app-staging.gogocash.co);
 * - SOLANA_PROGRAM_ID, SOLANA_PROGRAM_UPGRADE_AUTHORITY and
 *   SOLANA_PROGRAM_DEPLOY_SLOT from the record; SOLANA_USDC_MINT from the
 *   chosen vault (default: the vault on the §2.3 devnet USDC mint; any other
 *   mint, the demo-mint vault included, is refused);
 * - the four SOLANA_WITHDRAW_*_ENABLED switches BLANK: the master stays off
 *   (opt-in, the operator sets it to `true` last, on purpose) and the three
 *   opt-out switches are on; SOLANA_WITHDRAW_PILOT_APPROVED blank (production
 *   only);
 * - the four money thresholds with no safe default (--fee-floor-minor,
 *   --ata-fee-minor, --vault-low-atomic, --fee-payer-min-lamports) must be
 *   given; every defaulted limit and FX value is written explicitly, with the
 *   contract default unless overridden.
 *
 * Checks before anything is written (the rules of
 * apps/api/src/withdraw/solana/solana-rail-config.ts, re-implemented because
 * this script imports nothing from apps/api; the jest spec
 * solana-preview-env.contract.spec.ts loads a generated file into the real
 * loader to keep the two in step):
 * - the record has exactly the deploy-record shape, cluster devnet (mainnet is
 *   refused: preview attests devnet only, §7.7), the devnet genesis hash, the
 *   loader-v3 owner and a program id that is not the v0 placeholder;
 * - every key is §5.4 strict base58 of 32 bytes; integers match the loader's
 *   grammar and ranges (u64, 1..1000 claims, 0..10000 bps), min <= max;
 * - --claim-authority-pubkey is the chosen vault's claim authority and no other
 *   vault's (§7.7 one claim key per vault); it and --fee-payer-pubkey differ
 *   from the upgrade authority and the vault's admin and guardian (§7.7 key
 *   separation; the fee payer may equal the claim authority).
 * The program id must ALSO be the devnet id the deployed API build pins
 * (§7.7, release/manifest.json programIds.devnet). That pin is code, not
 * input: a build still pinning the v0 placeholder reports
 * config=incomplete(SOLANA_PROGRAM_ID) until the v0.1 pin ships.
 *
 * The output file follows scripts/solana-keypair-to-env.mjs exactly: written
 * under umask 077 through a temp file (mode 0600, never half-written), refused
 * inside a git worktree unless git-ignored, refused if it exists unless --force
 * (replace) or --append (keep every line; a blank NAME= line is filled in
 * place, a non-empty one is refused so nothing already there is clobbered).
 * --lane preview starts a new file with the GOGOCASH_RAILWAY_LANE marker the
 * apply script requires; any other lane, and --append to a production file,
 * is refused.
 *
 * Prints only names and the output path, never a value (none is secret; it
 * keeps the habit).
 *
 * Usage:
 *   node scripts/solana-preview-env.mjs \
 *     --deployment ../gogocash-public/deployments/devnet.json \
 *     --claim-authority-pubkey <API_CLAIM_PUBKEY> --fee-payer-pubkey <API_FEE_PAYER_PUBKEY> \
 *     --fee-floor-minor <satang> --ata-fee-minor <satang> \
 *     --vault-low-atomic <atomic> --fee-payer-min-lamports <lamports> \
 *     --out .env.railway.preview --append
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  LANE_MARKER,
  RefusalError,
  assertNotTrackable,
  base58Encode,
  envValue,
  readExisting,
  writeAtomically,
} from "./solana-keypair-to-env.mjs";

const DEVNET_GENESIS_HASH = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const DEVNET_USDC_MINT = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
const BPF_LOADER_UPGRADEABLE = "BPFLoaderUpgradeab1e11111111111111111111111";
const DEFAULT_PUBKEY = "11111111111111111111111111111111";
/** §2.4: base58(sha256("gogocash_cashback placeholder program id v0")); no key exists. */
const V0_PLACEHOLDER_PROGRAM_ID =
  "HWNF2cvXybfAjLbw2pydi7sNFmTfYBjpEWNtY3BJfCje";
/** §4.4 preview row (local uses it too). */
const PREVIEW_SIWS_DOMAIN = "app-staging.gogocash.co";
const PREVIEW_SIWS_URI = "https://app-staging.gogocash.co";
const DEFAULT_RPC_PROVIDER_LABEL = "devnet-public";
const SECRET_NAMES = [
  "SOLANA_RPC_URL",
  "SOLANA_CLAIM_AUTHORITY_KEYPAIR",
  "SOLANA_FEE_PAYER_KEYPAIR",
];

// The loader's grammars (solana-rail-config.ts).
const U64_MAX = 2n ** 64n - 1n;
const ATOMIC = /^(0|[1-9][0-9]{0,19})$/;
const SMALL_INTEGER = /^(0|[1-9][0-9]{0,8})$/;
const PROVIDER_LABEL = /^[A-Za-z0-9._-]{1,64}$/;
// The deploy record's grammars (gogocash-public src/admin/config.ts).
const HEX64 = /^[0-9a-f]{64}$/;
const COMMIT = /^[0-9a-f]{40}$/;
const VAULT_NAME = /^[a-z][a-z0-9-]{0,31}$/;
const TAG = /^v[0-9A-Za-z._-]{1,64}$/;
const REPOSITORY = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

const BASE58_ALPHABET =
  "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const STRICT_BASE58 = /^[1-9A-HJ-NP-Za-km-z]+$/;
const BASE58_LENGTH = { 32: [32, 44], 64: [64, 88] };

/** §5.4: the four rules, untrimmed, for n = 32 or 64 bytes. */
export function isStrictBase58(value, n) {
  if (typeof value !== "string" || !STRICT_BASE58.test(value)) return false;
  const [min, max] = BASE58_LENGTH[n];
  if (value.length < min || value.length > max) return false;
  let zeros = 0;
  while (zeros < value.length && value[zeros] === "1") zeros += 1;
  let number = 0n;
  for (const char of value.slice(zeros)) {
    number = number * 58n + BigInt(BASE58_ALPHABET.indexOf(char));
  }
  const body = [];
  while (number > 0n) {
    body.unshift(Number(number & 0xffn));
    number >>= 8n;
  }
  if (zeros + body.length !== n) return false;
  // Rule 4: the n bytes re-encode to the identical string.
  const bytes = new Uint8Array(n);
  bytes.set(body, zeros);
  return base58Encode(bytes) === value;
}

const u64 = (min) => (value) =>
  ATOMIC.test(value) && BigInt(value) >= min && BigInt(value) <= U64_MAX;
const integer = (min, max) => (value) =>
  SMALL_INTEGER.test(value) && Number(value) >= min && Number(value) <= max;

/** Money thresholds with no safe default: the operator must choose them. */
const REQUIRED_VALUES = [
  {
    flag: "--fee-floor-minor",
    name: "SOLANA_WITHDRAW_FEE_FLOOR_MINOR",
    valid: u64(0n),
    rule: "a u64 decimal (THB satang, §6.5)",
  },
  {
    flag: "--ata-fee-minor",
    name: "SOLANA_WITHDRAW_ATA_FEE_MINOR",
    valid: u64(0n),
    rule: "a u64 decimal (THB satang, §6.5)",
  },
  {
    flag: "--vault-low-atomic",
    name: "SOLANA_WITHDRAW_VAULT_LOW_ATOMIC",
    valid: u64(0n),
    rule: "a u64 decimal (USDC atomic units, §9.3)",
  },
  {
    flag: "--fee-payer-min-lamports",
    name: "SOLANA_WITHDRAW_FEE_PAYER_MIN_LAMPORTS",
    valid: u64(0n),
    rule: "a u64 decimal (lamports, §9.1)",
  },
];

/** Limits and FX with a contract default (§6.4, §6.6, §7.6, §9.1). */
const DEFAULTED_VALUES = [
  {
    flag: "--min-payout-atomic",
    name: "SOLANA_WITHDRAW_MIN_PAYOUT_ATOMIC",
    fallback: "1000000",
    valid: u64(1n),
    rule: "a u64 decimal of at least 1",
  },
  {
    flag: "--max-payout-atomic",
    name: "SOLANA_WITHDRAW_MAX_PAYOUT_ATOMIC",
    fallback: "5000000",
    valid: u64(1n),
    rule: "a u64 decimal of at least 1",
  },
  {
    flag: "--max-claims-per-day",
    name: "SOLANA_WITHDRAW_MAX_CLAIMS_PER_DAY",
    fallback: "3",
    valid: integer(1, 1000),
    rule: "an integer from 1 to 1000",
  },
  {
    flag: "--max-atomic-per-day",
    name: "SOLANA_WITHDRAW_MAX_ATOMIC_PER_DAY",
    fallback: "20000000",
    valid: u64(1n),
    rule: "a u64 decimal of at least 1",
  },
  {
    flag: "--fx-spread-bps",
    name: "SOLANA_WITHDRAW_FX_SPREAD_BPS",
    fallback: "0",
    valid: integer(0, 10000),
    rule: "an integer from 0 to 10000",
  },
  {
    flag: "--fx-max-age-seconds",
    name: "SOLANA_WITHDRAW_FX_MAX_AGE_SECONDS",
    fallback: "93600",
    valid: integer(1, 100_000_000),
    rule: "an integer from 1 to 100000000",
  },
  {
    flag: "--fx-min-e8",
    name: "SOLANA_WITHDRAW_FX_MIN_E8",
    fallback: "2500000000",
    valid: u64(1n),
    rule: "a u64 decimal of at least 1",
  },
  {
    flag: "--fx-max-e8",
    name: "SOLANA_WITHDRAW_FX_MAX_E8",
    fallback: "4500000000",
    valid: u64(1n),
    rule: "a u64 decimal of at least 1",
  },
  {
    flag: "--priority-fee-cap-microlamports",
    name: "SOLANA_WITHDRAW_PRIORITY_FEE_CAP_MICROLAMPORTS",
    fallback: "100000",
    valid: u64(0n),
    rule: "a u64 decimal",
  },
];

const VALUED_OPTIONS = new Map([
  ["--deployment", "deployment"],
  ["--vault", "vault"],
  ["--claim-authority-pubkey", "claimAuthority"],
  ["--fee-payer-pubkey", "feePayer"],
  ["--rpc-provider-label", "rpcProviderLabel"],
  ["--out", "out"],
  ["--lane", "lane"],
  ...[...REQUIRED_VALUES, ...DEFAULTED_VALUES].map(({ flag }) => [flag, flag]),
]);

const USAGE = `Usage: node scripts/solana-preview-env.mjs --deployment <deployments/devnet.json>
         --claim-authority-pubkey <base58> --fee-payer-pubkey <base58>
         ${REQUIRED_VALUES.map(({ flag }) => `${flag} <n>`).join(" ")}
         --out <file> [--lane preview] [--force | --append]
         [--vault <name or mint>] [--rpc-provider-label <label>]
         [${DEFAULTED_VALUES.map(({ flag }) => `${flag} <n>`).join("] [")}]
Writes the non-secret Solana rail settings of Railway preview (contract v0 §7.10).
Secrets are never written: use scripts/solana-keypair-to-env.mjs for the two
keypairs and \`railway variable set --stdin\` for SOLANA_RPC_URL.
`;

function parseArgs(argv) {
  const options = { force: false, append: false, help: false, values: {} };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--force" || arg === "--append") {
      options[arg.slice(2)] = true;
      continue;
    }
    if (arg === "--help" || arg === "-h") {
      options.help = true;
      continue;
    }
    const key = VALUED_OPTIONS.get(arg);
    if (!key) {
      throw new RefusalError(
        /^--[a-z][a-z0-9-]*$/.test(arg)
          ? `unknown option ${arg}.`
          : "unexpected argument; every input is a --option with a value.",
      );
    }
    if (options.values[key] !== undefined) {
      throw new RefusalError(`${arg} was given twice.`);
    }
    const value = argv[index + 1];
    if (value === undefined || value.startsWith("--")) {
      throw new RefusalError(`${arg} needs a value.`);
    }
    options.values[key] = value;
    index += 1;
  }
  if (options.help) return options;

  const missing = [
    ["--deployment", "deployment"],
    ["--claim-authority-pubkey", "claimAuthority"],
    ["--fee-payer-pubkey", "feePayer"],
    ...REQUIRED_VALUES.map(({ flag }) => [flag, flag]),
    ["--out", "out"],
  ]
    .filter(([, key]) => options.values[key] === undefined)
    .map(([flag]) => flag);
  if (missing.length > 0) {
    throw new RefusalError(
      `missing required option(s): ${missing.join(", ")}. The money thresholds have no safe default (contract §6.5, §9.1, §9.3); choose them explicitly.`,
    );
  }
  const lane = options.values.lane;
  if (lane !== undefined && lane !== "preview") {
    throw new RefusalError(
      "--lane must be preview; these are devnet settings, and §7.7 allows devnet only on preview.",
    );
  }
  if (options.force && options.append) {
    throw new RefusalError("--force and --append cannot be combined.");
  }
  if (lane !== undefined && options.append) {
    throw new RefusalError(
      "--lane cannot be combined with --append; the existing file already names its lane.",
    );
  }
  return options;
}

// ── deployments/devnet.json ────────────────────────────────────────────────

const RECORD_KEYS = [
  "schema",
  "cluster",
  "genesisHash",
  "programId",
  "programDataAddress",
  "upgradeAuthority",
  "loader",
  "deploySlot",
  "programHash",
  "soSha256",
  "source",
  "vaults",
];
const VAULT_KEYS = [
  "name",
  "mint",
  "vault",
  "vaultBump",
  "vaultTokenAccount",
  "admin",
  "guardian",
  "claimAuthority",
  "maxPerClaim",
  "maxPerDay",
  "initializeSignature",
];

function fail(where, message) {
  throw new RefusalError(`the --deployment record: ${where} ${message}`);
}

function asObject(value, where) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    fail(where, "must be a JSON object.");
  }
  return value;
}

function onlyKeys(object, allowed, where) {
  for (const key of Object.keys(object)) {
    if (!allowed.includes(key)) fail(where, `has an unknown key "${key}".`);
  }
  for (const key of allowed) {
    if (!Object.hasOwn(object, key)) fail(where, `is missing key "${key}".`);
  }
}

function asAddress(value, where) {
  if (!isStrictBase58(value, 32)) {
    fail(where, "must be a strict base58 32-byte address (§5.4).");
  }
  return value;
}

function asMatch(value, pattern, where, description) {
  if (typeof value !== "string" || !pattern.test(value)) {
    fail(where, `must be ${description}.`);
  }
  return value;
}

/**
 * Parses a deployments/<cluster>.json record with the deploy-record rules and
 * refuses anything but a devnet deployment of a real program id.
 */
function parseDeploymentRecord(json) {
  const where = "deployments/devnet.json";
  const record = asObject(json, where);
  onlyKeys(record, RECORD_KEYS, where);
  if (record.schema !== 1) fail(`${where}.schema`, "must be 1.");
  if (record.cluster === "mainnet") {
    throw new RefusalError(
      "the --deployment record is for mainnet; Railway preview attests devnet only (contract §7.7), so it is refused.",
    );
  }
  if (record.cluster !== "devnet")
    fail(`${where}.cluster`, 'must be "devnet".');
  if (record.genesisHash !== DEVNET_GENESIS_HASH) {
    fail(`${where}.genesisHash`, "must be the devnet genesis hash (§2.1).");
  }
  const programId = asAddress(record.programId, `${where}.programId`);
  if (programId === V0_PLACEHOLDER_PROGRAM_ID) {
    fail(
      `${where}.programId`,
      "is the v0 placeholder, which has no key and was never deployed (§2.4).",
    );
  }
  asAddress(record.programDataAddress, `${where}.programDataAddress`);
  const upgradeAuthority = asAddress(
    record.upgradeAuthority,
    `${where}.upgradeAuthority`,
  );
  if (record.loader !== BPF_LOADER_UPGRADEABLE) {
    fail(`${where}.loader`, "must be the loader-v3 address (§2.2).");
  }
  const deploySlot = asMatch(
    record.deploySlot,
    ATOMIC,
    `${where}.deploySlot`,
    "a decimal slot string",
  );
  if (BigInt(deploySlot) > U64_MAX) {
    fail(`${where}.deploySlot`, "must fit in a u64.");
  }
  asMatch(
    record.programHash,
    HEX64,
    `${where}.programHash`,
    "64 lowercase hex",
  );
  asMatch(record.soSha256, HEX64, `${where}.soSha256`, "64 lowercase hex");
  const source = asObject(record.source, `${where}.source`);
  onlyKeys(source, ["repository", "commit", "tag"], `${where}.source`);
  asMatch(
    source.repository,
    REPOSITORY,
    `${where}.source.repository`,
    "owner/name",
  );
  asMatch(source.commit, COMMIT, `${where}.source.commit`, "a 40-hex commit");
  asMatch(source.tag, TAG, `${where}.source.tag`, "a v* tag");

  if (!Array.isArray(record.vaults) || record.vaults.length === 0) {
    fail(`${where}.vaults`, "must be a non-empty JSON array.");
  }
  const vaults = record.vaults.map((value, index) => {
    const at = `${where}.vaults[${index}]`;
    const vault = asObject(value, at);
    onlyKeys(vault, VAULT_KEYS, at);
    asMatch(vault.name, VAULT_NAME, `${at}.name`, "a lowercase vault name");
    for (const key of [
      "mint",
      "vault",
      "vaultTokenAccount",
      "admin",
      "guardian",
      "claimAuthority",
    ]) {
      asAddress(vault[key], `${at}.${key}`);
    }
    if (
      !Number.isInteger(vault.vaultBump) ||
      vault.vaultBump < 0 ||
      vault.vaultBump > 255
    ) {
      fail(`${at}.vaultBump`, "must be an integer from 0 to 255.");
    }
    for (const key of ["maxPerClaim", "maxPerDay"]) {
      if (typeof vault[key] !== "string" || !u64(1n)(vault[key])) {
        fail(`${at}.${key}`, "must be a u64 decimal string above zero.");
      }
    }
    if (
      vault.initializeSignature !== null &&
      !isStrictBase58(vault.initializeSignature, 64)
    ) {
      fail(
        `${at}.initializeSignature`,
        "must be null or a strict base58 signature.",
      );
    }
    return vault;
  });
  for (const key of ["name", "mint"]) {
    if (new Set(vaults.map((vault) => vault[key])).size !== vaults.length) {
      fail(`${where}.vaults`, `repeats a vault ${key}.`);
    }
  }
  return { programId, upgradeAuthority, deploySlot, vaults };
}

/** The API's vault: the one on the devnet USDC mint, never the demo mint. */
function selectVault(vaults, selector) {
  const vault =
    selector === undefined
      ? vaults.find((candidate) => candidate.mint === DEVNET_USDC_MINT)
      : vaults.find(
          (candidate) =>
            candidate.name === selector || candidate.mint === selector,
        );
  if (!vault) {
    throw new RefusalError(
      selector === undefined
        ? "the --deployment record has no vault on the devnet USDC mint (§2.3); deploy and initialize the usdc vault first."
        : "--vault matches no vault in the --deployment record (by name or by mint).",
    );
  }
  if (vault.mint !== DEVNET_USDC_MINT) {
    throw new RefusalError(
      "--vault selects a vault that is not on the devnet USDC mint (§2.3). The demo-mint vault is for drills and has its own claim key; the API's SOLANA_USDC_MINT must be the USDC mint (§7.7).",
    );
  }
  return vault;
}

/** §7.7 one claim key per vault, and key separation. */
function checkKeys(record, vault, claimAuthority, feePayer) {
  for (const [flag, value] of [
    ["--claim-authority-pubkey", claimAuthority],
    ["--fee-payer-pubkey", feePayer],
  ]) {
    if (!isStrictBase58(value, 32)) {
      throw new RefusalError(
        `${flag} is not a strict base58 32-byte public key (§5.4); it was not printed.`,
      );
    }
    if (value === DEFAULT_PUBKEY) {
      throw new RefusalError(`${flag} must not be the default public key.`);
    }
    for (const [role, roleKey] of [
      ["the program upgrade authority", record.upgradeAuthority],
      ["the vault admin", vault.admin],
      ["the vault guardian", vault.guardian],
    ]) {
      if (value === roleKey) {
        throw new RefusalError(
          `${flag} must differ from ${role} (contract §7.7 key separation).`,
        );
      }
    }
  }
  if (claimAuthority !== vault.claimAuthority) {
    throw new RefusalError(
      "--claim-authority-pubkey is not the claim authority of the selected vault in the --deployment record; the API signs claims for that vault only (§7.7).",
    );
  }
  if (
    record.vaults.some(
      (other) => other !== vault && other.claimAuthority === claimAuthority,
    )
  ) {
    throw new RefusalError(
      "another vault in the --deployment record shares the claim authority; §7.7 allows one claim key per vault (the rail would latch).",
    );
  }
}

/**
 * Validates every input and returns the KEY=VALUE entries in §7.10 order.
 * Blank entries are written as NAME= (the apply script skips them).
 */
function buildEntries(record, values) {
  const vault = selectVault(record.vaults, values.vault);
  checkKeys(record, vault, values.claimAuthority, values.feePayer);

  const label = values.rpcProviderLabel ?? DEFAULT_RPC_PROVIDER_LABEL;
  if (!PROVIDER_LABEL.test(label)) {
    throw new RefusalError(
      "--rpc-provider-label must be 1 to 64 of A-Z a-z 0-9 . _ -.",
    );
  }

  const numbers = {};
  for (const spec of [...REQUIRED_VALUES, ...DEFAULTED_VALUES]) {
    const value = values[spec.flag] ?? spec.fallback;
    if (!spec.valid(value)) {
      throw new RefusalError(`${spec.flag} must be ${spec.rule}.`);
    }
    numbers[spec.name] = value;
  }
  for (const [min, max] of [
    ["SOLANA_WITHDRAW_MIN_PAYOUT_ATOMIC", "SOLANA_WITHDRAW_MAX_PAYOUT_ATOMIC"],
    ["SOLANA_WITHDRAW_FX_MIN_E8", "SOLANA_WITHDRAW_FX_MAX_E8"],
  ]) {
    if (BigInt(numbers[min]) > BigInt(numbers[max])) {
      const flag = (name) =>
        DEFAULTED_VALUES.find((spec) => spec.name === name).flag;
      throw new RefusalError(
        `${flag(min)} must not exceed ${flag(max)} (with the contract default for either one not given).`,
      );
    }
  }

  return [
    ["SOLANA_WITHDRAW_ENABLED", ""],
    ["SOLANA_WITHDRAW_REQUESTS_ENABLED", ""],
    ["SOLANA_WITHDRAW_SENDER_ENABLED", ""],
    ["SOLANA_WITHDRAW_RECONCILER_ENABLED", ""],
    ["SOLANA_CLUSTER", "devnet"],
    ["SOLANA_PROGRAM_ID", record.programId],
    ["SOLANA_USDC_MINT", vault.mint],
    ["SOLANA_CLAIM_AUTHORITY_PUBKEY", values.claimAuthority],
    ["SOLANA_FEE_PAYER_PUBKEY", values.feePayer],
    ["SOLANA_SIWS_DOMAIN", PREVIEW_SIWS_DOMAIN],
    ["SOLANA_SIWS_URI", PREVIEW_SIWS_URI],
    ["SOLANA_PROGRAM_UPGRADE_AUTHORITY", record.upgradeAuthority],
    ["SOLANA_PROGRAM_DEPLOY_SLOT", record.deploySlot],
    ["SOLANA_RPC_PROVIDER_LABEL", label],
    ["SOLANA_WITHDRAW_PILOT_APPROVED", ""],
    ...[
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
    ].map((name) => [name, numbers[name]]),
  ];
}

const HEADER = [
  "# Solana payout rail: non-secret settings for Railway preview (devnet), contract v0 §7.10.",
  "# Generated by scripts/solana-preview-env.mjs from a deployments/devnet.json record; regenerate, never hand-edit.",
  "# Secrets are never in this block: SOLANA_CLAIM_AUTHORITY_KEYPAIR and SOLANA_FEE_PAYER_KEYPAIR come from",
  "# scripts/solana-keypair-to-env.mjs, and SOLANA_RPC_URL is set on the service with `railway variable set --stdin`.",
  "# SOLANA_WITHDRAW_ENABLED is blank on purpose (rail off): the operator sets it to true last.",
  "# Blank REQUESTS/SENDER/RECONCILER switches mean on (opt-out, §7.5). PILOT_APPROVED is production-only.",
  "# SOLANA_PROGRAM_ID must also be the devnet program id the deployed API build pins (§7.7).",
  "# SOLANA_WITHDRAW_LOCAL_DEVNET is local-only (§7.7) and deliberately absent.",
];

/**
 * How the entries land in an existing file: a blank NAME= line is filled in
 * place, a missing name is appended, and a name the file already sets to a
 * value (or sets twice) is refused, so nothing already there is clobbered.
 */
function appendPlan(existing, entries) {
  const lines = existing.split("\n");
  let laneMarker = false;
  const positions = new Map();
  lines.forEach((line, index) => {
    if (line.startsWith(`${LANE_MARKER}=`)) {
      laneMarker = true;
      if (envValue(line.slice(LANE_MARKER.length + 1)) === "production") {
        throw new RefusalError(
          "the --out file is a production values file; these are devnet settings, which §7.7 allows only on preview.",
        );
      }
      return;
    }
    const name = /^([A-Z][A-Z0-9_]*)=/.exec(line)?.[1];
    if (name && entries.some(([entryName]) => entryName === name)) {
      positions.set(name, [...(positions.get(name) ?? []), index]);
    }
  });
  const repeated = [...positions].filter(([, at]) => at.length > 1);
  if (repeated.length > 0) {
    throw new RefusalError(
      `the --out file sets ${repeated.map(([name]) => name).join(", ")} more than once, which railway-apply-secrets.sh refuses; nothing was changed.`,
    );
  }
  const assigned = [...positions]
    .filter(([name, [index]]) => {
      return envValue(lines[index].slice(name.length + 1)) !== "";
    })
    .map(([name]) => name);
  if (assigned.length > 0) {
    throw new RefusalError(
      `the --out file already sets ${assigned.join(", ")}; nothing was changed. Delete those lines and run this again, or start a fresh file with --force (which also drops every other line, keypairs included).`,
    );
  }

  const filled = [...lines];
  const appended = [];
  for (const [name, value] of entries) {
    const at = positions.get(name);
    if (at) {
      const eol = filled[at[0]].endsWith("\r") ? "\r" : "";
      filled[at[0]] = `${name}=${value}${eol}`;
    } else {
      appended.push(`${name}=${value}`);
    }
  }
  let text = filled.join("\n");
  if (appended.length > 0) {
    const separator = text === "" || text.endsWith("\n") ? "" : "\n";
    text = `${text}${separator}${[...HEADER, ...appended].join("\n")}\n`;
  }
  return { text, laneMarker };
}

function readDeployment(file) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    throw new RefusalError(
      `cannot read the --deployment file (${error?.code ?? "error"}).`,
    );
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new RefusalError("the --deployment file is not valid JSON.");
  }
}

function listing(name, value) {
  if (value !== "") return `  ${name}`;
  if (name === "SOLANA_WITHDRAW_ENABLED") {
    return `  ${name} (blank: the rail stays off until the operator sets it to true, last)`;
  }
  if (name === "SOLANA_WITHDRAW_PILOT_APPROVED") {
    return `  ${name} (blank: production only)`;
  }
  return `  ${name} (blank: on)`;
}

function main(argv) {
  const options = parseArgs(argv);
  if (options.help) {
    process.stdout.write(USAGE);
    return;
  }
  process.umask(0o077);

  const record = parseDeploymentRecord(
    readDeployment(path.resolve(options.values.deployment)),
  );
  const entries = buildEntries(record, options.values);

  const outPath = path.resolve(options.values.out);
  if (
    !fs
      .statSync(path.dirname(outPath), { throwIfNoEntry: false })
      ?.isDirectory()
  ) {
    throw new RefusalError("the --out directory does not exist.");
  }
  assertNotTrackable(outPath);

  let text;
  let laneMarker;
  if (options.append) {
    ({ text, laneMarker } = appendPlan(readExisting(outPath), entries));
  } else {
    const lane = options.values.lane;
    laneMarker = lane !== undefined;
    text = [
      ...(laneMarker ? [`${LANE_MARKER}=${lane}`] : []),
      ...HEADER,
      ...entries.map(([name, value]) => `${name}=${value}`),
      "",
    ].join("\n");
  }
  writeAtomically(outPath, text, options.force || options.append);

  process.stdout.write(
    [
      `wrote ${entries.length} Solana preview settings to ${outPath} (mode 0600):`,
      ...entries.map(([name, value]) => listing(name, value)),
      `not written (secrets): ${SECRET_NAMES.join(", ")}`,
      ...(laneMarker
        ? []
        : [
            `note: the file has no ${LANE_MARKER} marker, so railway-apply-secrets.sh will dry-run it but not apply it.`,
          ]),
      "",
    ].join("\n"),
  );
}

function isDirectExecution() {
  if (!process.argv[1]) return false;
  try {
    return (
      fs.realpathSync(process.argv[1]) ===
      fs.realpathSync(fileURLToPath(import.meta.url))
    );
  } catch {
    return false;
  }
}

if (isDirectExecution()) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    const message =
      error instanceof RefusalError
        ? error.message
        : `unexpected ${error?.code ?? error?.name ?? "error"}.`;
    process.stderr.write(`ERROR: ${message}\n`);
    process.exitCode = error instanceof RefusalError ? 2 : 1;
  }
}
