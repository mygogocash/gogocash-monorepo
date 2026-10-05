// B0 spike (#2993): verify a device signature with the public SDK verifier.
// Usage: GOGOCASH_PUBLIC=/path/to/gogocash-public node verify-consent-signature.mjs result.json
// result.json is one `[mwa-spike]` logcat line (address, signatureB58,
// signedMessageB64). The message is re-rendered from the contract §4.6 inputs
// with recipient = the wallet address, exactly as the API would render it.
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { pathToFileURL } from "node:url";

const root = process.env.GOGOCASH_PUBLIC;
if (!root) throw new Error("set GOGOCASH_PUBLIC");
const sdk = (file) => import(pathToFileURL(path.join(root, "src", file)).href);
const { renderConsentMessage, verifyConsentSignature } = await sdk("siws.ts");
const { decodeStrictBase58 } = await sdk("base58.ts");

const result = JSON.parse(readFileSync(process.argv[2], "utf8"));
const input = {
  cluster: "devnet",
  recipient: result.address,
  amountAtomic: 3972030n,
  deductedMinor: 15000n,
  feeMinor: 1500n,
  nonce: "75443685f715416cc93848184b356559",
  issuedAtMs: Date.parse("2026-10-02T03:04:05.678Z"),
  withdrawalId: "cddbbad6db231771bc0060be",
  payoutIdHex: "c6a87a9e170995438a78874587cb95773a9fa752c5b1633c9e7ae23928c88021",
  programId: "HWNF2cvXybfAjLbw2pydi7sNFmTfYBjpEWNtY3BJfCje",
};

// Self-check: the verbatim §4.6 fixture renders to the contract's sha256.
const fixture = renderConsentMessage({ ...input, recipient: "HupSGTuM8ra7TEsYhF4M2NuDt3iEPQVJv3WGnrtDg9D4" });
const fixtureSha = createHash("sha256").update(fixture).digest("hex");

const expected = renderConsentMessage(input);
const returned = Buffer.from(result.signedMessageB64 ?? "", "base64");
const publicKey = decodeStrictBase58(result.address, 32);
const signature = decodeStrictBase58(result.signatureB58, 64);
const tampered = Uint8Array.from(expected);
tampered[tampered.length - 1] ^= 0x01;

console.log(JSON.stringify({
  fixture_sha256_matches_contract:
    fixtureSha === "bfe513dd2f04a2b297170eaf366ef06710189d1a778e94230634979a4db7ac36",
  rendered_bytes: expected.length,
  rendered_sha256: createHash("sha256").update(expected).digest("hex"),
  returned_prefix_bytes: returned.length,
  returned_prefix_identical: returned.length === 0 ? "empty" : Buffer.compare(returned, Buffer.from(expected)) === 0,
  verify: verifyConsentSignature(publicKey, expected, signature),
  verify_one_byte_flipped: verifyConsentSignature(publicKey, tampered, signature),
  verify_trailing_newline: verifyConsentSignature(publicKey, Buffer.concat([expected, Buffer.from("\n")]), signature),
}, null, 2));
