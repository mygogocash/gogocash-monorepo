import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const offerDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const formOfferDir = resolve(offerDir, "form-offer");

const MODULE = /\.tsx?$/;
const TEST = /\.test\.tsx?$/;

/** One module under `form-offer/`, e.g. `"MediaSection.tsx"`. */
export function readFormOfferModule(fileName: string): string {
  return readFileSync(resolve(formOfferDir, fileName), "utf8");
}

/**
 * FormOffer's whole source for the source-signal tests: the `FormOffer.tsx`
 * entry followed by every module under `form-offer/` in file-name order.
 * The form was split across these modules, so a signal the tests look for may
 * live in any of them.
 */
export function readFormOfferSource(): string {
  const modules = readdirSync(formOfferDir)
    .filter((name) => MODULE.test(name) && !TEST.test(name))
    .sort()
    .map(readFormOfferModule);
  return [
    readFileSync(resolve(offerDir, "FormOffer.tsx"), "utf8"),
    ...modules,
  ].join("\n");
}
