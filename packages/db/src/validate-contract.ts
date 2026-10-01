// Validates a contract against contracts/contract.schema.json. Errors name the
// failing location and rule only; a contract holds no values, and neither do
// its errors.

import { readFileSync } from "node:fs";

import { Ajv2020 } from "ajv/dist/2020.js";

import type { Contract } from "./contract.ts";

const schema = JSON.parse(
  readFileSync(
    new URL("../contracts/contract.schema.json", import.meta.url),
    "utf8",
  ),
) as object;

const ajv = new Ajv2020({
  allErrors: true,
  strict: true,
  allowUnionTypes: true,
});
const check = ajv.compile<Contract>(schema);

export interface ContractError {
  readonly at: string;
  readonly rule: string;
}

export function validateContract(
  candidate: unknown,
): { ok: true; contract: Contract } | { ok: false; errors: ContractError[] } {
  if (check(candidate)) return { ok: true, contract: candidate };
  return {
    ok: false,
    errors: (check.errors ?? []).map((error) => ({
      at: error.instancePath || "/",
      rule: error.keyword,
    })),
  };
}
