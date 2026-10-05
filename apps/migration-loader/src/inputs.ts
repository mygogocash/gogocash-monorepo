// The loader's file inputs (#3022): the code contracts, the domain map, the
// disposition register export and the optional HMAC key file. Every refusal
// is an InputError with a fixed code and, at most, a file's base name; a key
// or a register row is never echoed.

import { closeSync, constants, fstatSync, openSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  DispositionRegisterError,
  parseDispositionRegister,
  type DispositionRegister,
} from "../../../packages/data-model/src/apply-disposition.ts";
import type { Contract } from "../../../packages/db/src/contract.ts";
import { DomainError, parseDomains, type Domains } from "../../../packages/db/src/ddl/domains.ts";
import { validateContract } from "../../../packages/db/src/validate-contract.ts";

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const DEFAULT_CONTRACTS_DIR = join(REPO_ROOT, "packages/db/contracts/code");
const DEFAULT_DOMAINS_FILE = join(REPO_ROOT, "packages/db/ddl/domains.json");
const DEFAULT_REGISTER_FILE = join(REPO_ROOT, "docs/migration/disposition-register.json");

export type InputErrorCode =
  | "contracts-unreadable"
  | "contract-unreadable"
  | "contract-invalid"
  | "contract-duplicate"
  | "domains-invalid"
  | "register-unreadable"
  | "register-invalid"
  | "register-not-signed"
  | "hmac-key-unreadable"
  | "hmac-key-mode"
  | "hmac-key-invalid";

export class InputError extends Error {
  readonly code: InputErrorCode;

  constructor(code: InputErrorCode, file?: string) {
    super(file === undefined ? code : `${code}: ${file}`);
    this.name = "InputError";
    this.code = code;
  }
}

export interface LoadInputsOptions {
  readonly contractsDir?: string;
  readonly domainsFile?: string;
  readonly registerFile?: string;
  /** 'signed' (the default for a run) refuses any row still proposed. */
  readonly registerStatus: "signed" | "any";
  readonly hmacKeyFile?: string;
}

export interface LoaderInputs {
  readonly contracts: readonly Contract[];
  readonly domains: Domains;
  readonly register: DispositionRegister;
  readonly hmacKey?: Uint8Array;
}

const MIN_KEY_HEX = 64;
const HEX = /^(?:[0-9a-f]{2})+$/i;

function readJson(path: string, unreadable: InputErrorCode): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new InputError(unreadable, basename(path));
  }
}

function readContracts(dir: string): Contract[] {
  let names: string[];
  try {
    names = readdirSync(dir)
      .filter((name) => name.endsWith(".json"))
      .sort();
  } catch {
    throw new InputError("contracts-unreadable");
  }
  const contracts: Contract[] = [];
  const seen = new Set<string>();
  for (const name of names) {
    const checked = validateContract(readJson(join(dir, name), "contract-unreadable"));
    if (!checked.ok) throw new InputError("contract-invalid", name);
    const key = `${checked.contract.namespace.db ?? ""}.${checked.contract.namespace.collection}`;
    if (seen.has(key)) throw new InputError("contract-duplicate", name);
    seen.add(key);
    contracts.push(checked.contract);
  }
  return contracts;
}

/**
 * The HMAC key: a file of mode 0600 (opened without following a link)
 * holding at least 64 hex characters, so at least the 32 bytes
 * applyDisposition requires. Surrounding whitespace is ignored.
 */
function readHmacKey(path: string): Uint8Array {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch {
    throw new InputError("hmac-key-unreadable");
  }
  let text: string;
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new InputError("hmac-key-unreadable");
    if ((stat.mode & 0o777) !== 0o600) throw new InputError("hmac-key-mode");
    text = readFileSync(fd, "utf8").trim();
  } finally {
    closeSync(fd);
  }
  if (text.length < MIN_KEY_HEX || !HEX.test(text)) throw new InputError("hmac-key-invalid");
  return Uint8Array.from(Buffer.from(text, "hex"));
}

export function loadInputs(options: LoadInputsOptions): LoaderInputs {
  const contracts = readContracts(options.contractsDir ?? DEFAULT_CONTRACTS_DIR);
  const domainsFile = options.domainsFile ?? DEFAULT_DOMAINS_FILE;
  let domains: Domains;
  try {
    domains = parseDomains(readJson(domainsFile, "domains-invalid"));
  } catch (error) {
    if (error instanceof DomainError) throw new InputError("domains-invalid", basename(domainsFile));
    throw error;
  }
  const registerFile = options.registerFile ?? DEFAULT_REGISTER_FILE;
  let register: DispositionRegister;
  try {
    register = parseDispositionRegister(readJson(registerFile, "register-unreadable"));
  } catch (error) {
    if (error instanceof DispositionRegisterError) throw new InputError("register-invalid", basename(registerFile));
    throw error;
  }
  if (options.registerStatus === "signed" && register.rows.some((row) => row.status !== "signed")) {
    throw new InputError("register-not-signed", basename(registerFile));
  }
  if (options.registerStatus !== "signed" && options.registerStatus !== "any") {
    throw new InputError("register-invalid");
  }
  const hmacKey = options.hmacKeyFile === undefined ? undefined : readHmacKey(options.hmacKeyFile);
  return hmacKey === undefined ? { contracts, domains, register } : { contracts, domains, register, hmacKey };
}
