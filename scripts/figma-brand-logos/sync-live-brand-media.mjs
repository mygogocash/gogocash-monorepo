#!/usr/bin/env node
/**
 * Bulk-sync the checked-in brand logo/banner library through the production
 * admin BFF. Dry-run is the default; every mutating mode requires an explicit
 * flag and an encrypted NextAuth session cookie supplied through stdin.
 */
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, "../..");
const DEFAULT_MANIFEST_PATH = path.join(
  REPO_ROOT,
  "docs/assets/brand-logos/manifest.json",
);
const DEFAULT_ADMIN_BASE_URL = "https://admin.gogocash.co";
const DEFAULT_API_BASE_URL = "https://api.gogocash.co";
const DEFAULT_PAGE_LIMIT = 1000;
const CANARY_SLUG_GROUPS = [
  ["agoda"],
  ["adidas"],
  ["shopee", "shopee_th"],
  ["tripcom"],
  ["sephora", "sephora_th"],
];
const DRIVE_FILE_ALIASES = new Map([["unipinunipin", "unipin"]]);
const ASSET_MATCH_ALIASES = new Map([
  ["airasia", ["airasia_move"]],
  ["domino_s_pizza", ["dominos_pizza"]],
  ["etihad", ["etihad_airways"]],
  ["klook", ["klook_travel"]],
  ["lotus_s", ["lotuss"]],
  ["ninja_wifi129", ["ninja_wifi"]],
  ["omio", ["omio_goeuro"]],
  ["powerbuy", ["power_buy"]],
  ["super_sport", ["supersports"]],
  ["wps", ["wps_software"]],
]);
const MUTATING_MODES = new Set(["apply", "resume", "rollback"]);
const MEDIA_FIELDS = [
  "logo",
  "logo_desktop",
  "logo_mobile",
  "logo_circle",
  "banner",
  "banner_mobile",
];
const PROGRAM_AND_REGION_SUFFIXES = new Set([
  "ae",
  "asia",
  "au",
  "b2b",
  "bonus",
  "br",
  "ca",
  "cpa",
  "cpi",
  "cpl",
  "cpo",
  "cps",
  "deeplinkable",
  "es",
  "fr",
  "general",
  "global",
  "hk",
  "id",
  "in",
  "india",
  "indonesia",
  "kol",
  "kr",
  "malaysia",
  "my",
  "new",
  "nz",
  "ph",
  "philippines",
  "referral",
  "sg",
  "singapore",
  "south",
  "talent",
  "th",
  "thailand",
  "uk",
  "us",
  "usa",
  "vn",
]);

export const APPROVED_LAZADA_OFFER_ID = "6a5ee0caa19f58525d294a2d";

function valueAfter(argv, prefix) {
  return argv
    .find((arg) => arg.startsWith(prefix))
    ?.slice(prefix.length)
    ?.trim();
}

export function parseArgs(argv) {
  const apply = argv.includes("--apply");
  const resumeDir = valueAfter(argv, "--resume=");
  const rollbackDir = valueAfter(argv, "--rollback=");
  const explicitDryRun = argv.includes("--dry-run");
  const selectedMutations = [
    apply,
    Boolean(resumeDir),
    Boolean(rollbackDir),
  ].filter(Boolean).length;
  if (selectedMutations > 1 || (explicitDryRun && selectedMutations > 0)) {
    throw new Error(
      "Choose exactly one mutating mode: --apply, --resume=<run>, or --rollback=<run>",
    );
  }
  const mode = rollbackDir
    ? "rollback"
    : resumeDir
      ? "resume"
      : apply
        ? "apply"
        : "dry-run";
  const canary = argv.includes("--canary");
  if (canary && mode !== "apply") {
    throw new Error("--canary is only valid with --apply");
  }
  if (mode === "apply" && !canary) {
    throw new Error("Production apply must start with --apply --canary");
  }
  const runDir =
    rollbackDir || resumeDir || valueAfter(argv, "--run-dir=") || undefined;
  const assetRoot = valueAfter(argv, "--asset-root=") || undefined;
  if (assetRoot && !["apply", "dry-run"].includes(mode)) {
    throw new Error("--asset-root is only valid for dry-run or apply");
  }
  const onlyOfferId = valueAfter(argv, "--only-offer-id=") || undefined;
  if (onlyOfferId && mode !== "rollback") {
    throw new Error("--only-offer-id is only valid with --rollback");
  }
  const onlyAsset = valueAfter(argv, "--only-asset=") || undefined;
  if (onlyAsset && mode !== "resume") {
    throw new Error("--only-asset is only valid with --resume");
  }
  return {
    adminBaseUrl:
      valueAfter(argv, "--admin-base-url=") || DEFAULT_ADMIN_BASE_URL,
    apiBaseUrl: valueAfter(argv, "--api-base-url=") || DEFAULT_API_BASE_URL,
    assetRoot,
    canary,
    mode,
    onlyAsset,
    onlyOfferId,
    runDir,
  };
}

function literalBrandName(value) {
  return String(value || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\./g, "")
    .replace(/[’']/g, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .replace(/_+/g, "_");
}

export function normalizeBrandName(value) {
  const tokens = literalBrandName(value).split("_").filter(Boolean);
  while (
    tokens.length > 1 &&
    PROGRAM_AND_REGION_SUFFIXES.has(tokens[tokens.length - 1])
  ) {
    tokens.pop();
  }
  if (
    tokens.length >= 3 &&
    tokens.slice(-3).join("_") === "publisher_referral_program"
  ) {
    tokens.splice(-3);
  }
  return tokens.join("_");
}

export function buildAssetCatalog(manifest) {
  const bySlug = new Map();
  for (const row of manifest) {
    const slug = String(row.slug || "")
      .trim()
      .toLowerCase();
    if (!slug) continue;
    const entry = bySlug.get(slug) ?? {
      brand: String(row.brand || slug).trim(),
      slug,
      logoPath: null,
      bannerPath: null,
    };
    if (row.category === "logo-circle") entry.logoPath = row.relativePath;
    if (row.category === "shop-page-banner")
      entry.bannerPath = row.relativePath;
    bySlug.set(slug, entry);
  }
  return [...bySlug.values()]
    .filter((entry) => entry.logoPath && entry.bannerPath)
    .map((entry) => ({
      ...entry,
      keys: [
        ...new Set([
          normalizeBrandName(entry.brand),
          normalizeBrandName(entry.slug),
          ...(
            ASSET_MATCH_ALIASES.get(normalizeBrandName(entry.slug)) || []
          ).map(normalizeBrandName),
        ]),
      ].filter(Boolean),
    }))
    .sort((left, right) => left.slug.localeCompare(right.slug));
}

function driveFileKey(fileName, kind) {
  const withoutPrefix =
    kind === "logo"
      ? String(fileName).replace(/^Logo=/i, "")
      : String(fileName);
  const key = normalizeBrandName(withoutPrefix.replace(/\.png$/i, ""));
  return DRIVE_FILE_ALIASES.get(key) || key;
}

function uniqueDriveFiles(files, kind) {
  const byKey = new Map();
  for (const fileName of files.filter((entry) => /\.png$/i.test(entry))) {
    const key = driveFileKey(fileName, kind);
    if (!key) continue;
    if (byKey.has(key)) {
      throw new Error(`Drive has duplicate normalized ${kind} name "${key}"`);
    }
    byKey.set(key, fileName);
  }
  return byKey;
}

export function buildDriveAssetCatalog({ assetRoot, logoFiles, coverFiles }) {
  const root = path.resolve(assetRoot);
  const logos = uniqueDriveFiles(logoFiles, "logo");
  const covers = uniqueDriveFiles(coverFiles, "cover");
  const assets = [];
  const unpairedLogos = [];
  for (const [key, logoFile] of logos) {
    const coverFile = covers.get(key);
    if (!coverFile) {
      unpairedLogos.push(logoFile);
      continue;
    }
    assets.push({
      brand: logoFile.replace(/^Logo=/i, "").replace(/\.png$/i, ""),
      slug: key,
      logoPath: path.join(root, "Brand Logo 1_1", logoFile),
      bannerPath: path.join(root, "Cover", coverFile),
      keys: [
        ...new Set([
          key,
          ...(ASSET_MATCH_ALIASES.get(key) || []).map(normalizeBrandName),
        ]),
      ].filter(Boolean),
    });
  }
  const unpairedCovers = [...covers]
    .filter(([key]) => !logos.has(key))
    .map(([, fileName]) => fileName)
    .sort();
  return {
    assets: assets.sort((left, right) => left.slug.localeCompare(right.slug)),
    unpairedLogos: unpairedLogos.sort(),
    unpairedCovers,
  };
}

async function fingerprintFile(filePath) {
  const bytes = await fs.readFile(filePath);
  return {
    bytes: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}

export function verifySourceFingerprint(bytes, expected, label) {
  if (!expected) return;
  const actual = {
    bytes: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
  if (actual.bytes !== expected.bytes || actual.sha256 !== expected.sha256) {
    throw new Error(`${label} changed after planning; refusing upload`);
  }
}

async function readPlannedSource(filePath, expected, label) {
  const bytes = await fs.readFile(path.resolve(REPO_ROOT, filePath));
  verifySourceFingerprint(bytes, expected, label);
  return bytes;
}

export async function loadDriveAssetCatalog(assetRoot) {
  const root = path.resolve(assetRoot);
  const logoDir = path.join(root, "Brand Logo 1_1");
  const coverDir = path.join(root, "Cover");
  const [logoFiles, coverFiles] = await Promise.all([
    fs.readdir(logoDir),
    fs.readdir(coverDir),
  ]);
  const catalog = buildDriveAssetCatalog({
    assetRoot: root,
    logoFiles,
    coverFiles,
  });
  const assets = await Promise.all(
    catalog.assets.map(async (asset) => ({
      ...asset,
      logoSource: await fingerprintFile(asset.logoPath),
      bannerSource: await fingerprintFile(asset.bannerPath),
    })),
  );
  return { ...catalog, assets, assetRoot: root };
}

function offerKeys(offer) {
  return [
    ...new Set(
      [offer.offer_name_display, offer.offer_name]
        .map(normalizeBrandName)
        .filter(Boolean),
    ),
  ];
}

function resolveOfferAsset(offer, assets) {
  const keys = new Set(offerKeys(offer));
  const candidates = assets.filter((asset) =>
    asset.keys.some((key) => keys.has(key)),
  );
  if (candidates.length === 0) {
    return { kind: "unmatched", candidates: [] };
  }
  const ranked = [...candidates].sort((left, right) =>
    left.slug.localeCompare(right.slug),
  );
  const generic = ranked.filter(
    (asset) => literalBrandName(asset.slug) === normalizeBrandName(asset.slug),
  );
  if (generic.length === 1) {
    return { kind: "matched", asset: generic[0], candidates: ranked };
  }
  if (generic.length > 1 || ranked.length > 1) {
    return { kind: "ambiguous", candidates: ranked };
  }
  return { kind: "matched", asset: ranked[0], candidates: ranked };
}

export function classifyOffers({ offers, assets }) {
  const seenIds = new Set();
  const result = {
    ambiguous: [],
    protected: [],
    unmatched: [],
    update: [],
  };
  for (const offer of offers) {
    const id = String(offer?._id || "");
    if (!id) throw new Error("Every live offer must have an _id");
    if (seenIds.has(id)) throw new Error(`Duplicate live offer id: ${id}`);
    seenIds.add(id);
    const resolved = resolveOfferAsset(offer, assets);
    if (resolved.kind === "unmatched") {
      result.unmatched.push({ offer, reason: "no-asset-match" });
      continue;
    }
    if (resolved.kind === "ambiguous") {
      result.ambiguous.push({
        offer,
        reason: "asset-match-tie",
        candidateSlugs: resolved.candidates.map((entry) => entry.slug).sort(),
      });
      continue;
    }
    if (id === APPROVED_LAZADA_OFFER_ID) {
      if (resolved.asset.slug !== "lazada") {
        result.ambiguous.push({
          offer,
          reason: "approved-lazada-identity-drift",
          candidateSlugs: [resolved.asset.slug],
        });
      } else {
        result.protected.push({
          offer,
          asset: resolved.asset,
          reason: "founder-approved-reference",
        });
      }
      continue;
    }
    result.update.push({ offer, asset: resolved.asset });
  }
  for (const entries of Object.values(result)) {
    entries.sort((left, right) =>
      String(left.offer._id).localeCompare(String(right.offer._id)),
    );
  }
  const classified =
    result.update.length +
    result.protected.length +
    result.unmatched.length +
    result.ambiguous.length;
  if (classified !== offers.length) {
    throw new Error(
      `Classification accounting failed: ${classified}/${offers.length}`,
    );
  }
  return result;
}

export function selectCanaryTargets(targets) {
  return CANARY_SLUG_GROUPS.map((slugs) => {
    const matches = targets
      .filter((target) => slugs.includes(target.asset.slug))
      .sort((left, right) =>
        String(left.offer._id).localeCompare(String(right.offer._id)),
      );
    if (matches.length === 0) {
      throw new Error(
        `Canary asset "${slugs.join("/")}" has no matching live offer`,
      );
    }
    return matches[0];
  });
}

export function buildMediaFormData({
  logo,
  banner,
  logoName = "brand-logo.png",
  bannerName = "brand-banner.png",
}) {
  const form = new FormData();
  form.append(
    "logo_desktop",
    new Blob([logo], { type: "image/png" }),
    logoName,
  );
  form.append("banner", new Blob([banner], { type: "image/png" }), bannerName);
  return form;
}

export function latestJournalState(records) {
  const latest = new Map();
  for (const record of records) {
    if (record?.offerId) latest.set(String(record.offerId), record);
  }
  return latest;
}

export function selectResumeTargets({
  targets,
  metadata,
  journalRecords,
  onlyAsset,
}) {
  const canaryIds = new Set(metadata?.canaryOfferIds || []);
  if (metadata?.mode !== "apply" || canaryIds.size === 0) {
    throw new Error("Resume requires a canary-gated apply run");
  }
  const canaryTargets = targets.filter((target) =>
    canaryIds.has(String(target.offer._id)),
  );
  if (canaryTargets.length !== canaryIds.size) {
    throw new Error("Saved canary IDs do not match the full production plan");
  }
  const state = latestJournalState(journalRecords);
  const canaryComplete = [...canaryIds].every((id) =>
    ["verified", "rollback_verified"].includes(state.get(id)?.status),
  );
  if (!canaryComplete) {
    return {
      stage: "canary",
      shouldUnlock: false,
      targets: canaryTargets,
    };
  }
  const rollbackRehearsed = journalRecords.some(
    (record) =>
      record?.status === "rollback_verified" &&
      canaryIds.has(String(record.offerId)),
  );
  const alreadyUnlocked = journalRecords.some(
    (record) => record?.status === "rollout_unlocked",
  );
  if (!rollbackRehearsed && !alreadyUnlocked) {
    throw new Error(
      "Canary is verified; rehearse --rollback on one canary before rollout",
    );
  }
  let rolloutTargets = targets;
  if (onlyAsset) {
    const selectedTargets = targets.filter(
      (target) => target.asset.slug === onlyAsset,
    );
    if (selectedTargets.length === 0) {
      throw new Error(`Asset "${onlyAsset}" has no target in the saved plan`);
    }
    const rolledBackCanaries = canaryTargets.filter(
      (target) =>
        state.get(String(target.offer._id))?.status === "rollback_verified",
    );
    rolloutTargets = [
      ...new Map(
        [...rolledBackCanaries, ...selectedTargets].map((target) => [
          String(target.offer._id),
          target,
        ]),
      ).values(),
    ];
  }
  return {
    stage: "rollout",
    shouldUnlock: !alreadyUnlocked,
    targets: rolloutTargets,
  };
}

export function buildRollbackTargets({ before, journalState, onlyOfferId }) {
  const byOffer = new Map(
    before.map((entry) => [String(entry.offerId), entry]),
  );
  const ids = [...journalState.entries()]
    .filter(
      ([id, state]) =>
        state.status === "verified" && (!onlyOfferId || id === onlyOfferId),
    )
    .map(([id]) => id)
    .sort();
  if (onlyOfferId && !ids.includes(onlyOfferId)) {
    throw new Error(`Offer ${onlyOfferId} is not a verified rollback target`);
  }
  const targets = ids.map((id) => {
    const entry = byOffer.get(id);
    if (!entry?.archivedLogoPath || !entry?.archivedBannerPath) {
      throw new Error(`Rollback archive is incomplete for offer ${id}`);
    }
    return entry;
  });
  if (targets.length === 0) throw new Error("No verified offers to roll back");
  return targets;
}

export async function executeTargets({
  mode,
  targets,
  journalState = new Map(),
  dependencies,
  batchSize = 10,
}) {
  if (mode === "dry-run") {
    return { planned: targets.length, processed: 0, skipped: 0 };
  }
  if (mode !== "apply" && mode !== "resume") {
    throw new Error(`executeTargets does not support mode "${mode}"`);
  }
  let processed = 0;
  let skipped = 0;
  const checkpoint = async (index) => {
    const completed = index + 1;
    if (completed % batchSize === 0 || completed === targets.length) {
      await dependencies.batchCheckpoint?.({
        completed,
        processed,
        skipped,
        total: targets.length,
      });
    }
  };
  for (const [index, target] of targets.entries()) {
    const id = String(target.offer._id);
    const prior = journalState.get(id);
    if (prior?.status === "verified") {
      skipped += 1;
      await checkpoint(index);
      continue;
    }
    if (prior?.status === "uploaded") {
      const after = await dependencies.verifyOffer(target, prior);
      await dependencies.journal({
        offerId: id,
        status: "verified",
        after,
      });
      processed += 1;
      await checkpoint(index);
      continue;
    }
    const current = await dependencies.preflightOffer(target, prior);
    let archived = prior?.status === "archived" ? prior.before : undefined;
    if (!archived) {
      archived = await dependencies.archiveExisting(target, current);
      await dependencies.journal({
        offerId: id,
        status: "archived",
        before: archived,
      });
    }
    const uploaded = await dependencies.uploadOffer(target);
    await dependencies.journal({
      offerId: id,
      status: "uploaded",
      uploaded,
    });
    const after = await dependencies.verifyOffer(target, { uploaded });
    await dependencies.journal({
      offerId: id,
      status: "verified",
      after,
    });
    processed += 1;
    await checkpoint(index);
  }
  return { planned: targets.length, processed, skipped };
}

function trimUrl(value) {
  return typeof value === "string" ? value.trim() : "";
}

function offerSnapshot(offer) {
  return {
    _id: String(offer._id),
    offer_name: String(offer.offer_name || ""),
    offer_name_display: String(offer.offer_name_display || ""),
    disabled: Boolean(offer.disabled),
    status: String(offer.status || ""),
    ...Object.fromEntries(
      MEDIA_FIELDS.map((field) => [field, trimUrl(offer[field])]),
    ),
  };
}

function assertSameSnapshot(expected, actual) {
  const left = offerSnapshot(expected);
  const right = offerSnapshot(actual);
  if (JSON.stringify(left) !== JSON.stringify(right)) {
    throw new Error(
      `Offer ${left._id} changed after planning; refusing overwrite`,
    );
  }
}

function unwrapOffer(body) {
  if (body && typeof body === "object" && body.data && !body._id) {
    return body.data;
  }
  return body;
}

async function fetchJson(url, options = {}, fetchImpl = fetch) {
  const response = await fetchImpl(url, {
    ...options,
    headers: {
      Accept: "application/json",
      ...options.headers,
    },
  });
  const text = await response.text();
  let body;
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    body = { raw: text.slice(0, 300) };
  }
  if (!response.ok) {
    throw new Error(
      `Request failed ${response.status} ${new URL(url).pathname}: ${
        body?.message || "unexpected response"
      }`,
    );
  }
  return body;
}

async function fetchLiveOffers(apiBaseUrl, fetchImpl = fetch) {
  const offers = [];
  let page = 1;
  let totalPages = 1;
  do {
    const url = new URL("/offer", `${apiBaseUrl.replace(/\/+$/, "")}/`);
    url.searchParams.set("page", String(page));
    url.searchParams.set("limit", String(DEFAULT_PAGE_LIMIT));
    const body = await fetchJson(url, {}, fetchImpl);
    if (!Array.isArray(body.data)) {
      throw new Error("Production offer response is missing data[]");
    }
    offers.push(...body.data);
    totalPages = Number(body.totalPages || 1);
    page += 1;
  } while (page <= totalPages);
  return offers;
}

export async function fetchOffer(apiBaseUrl, id, fetchImpl = fetch) {
  // The public detail contract intentionally omits raw banner/status fields.
  // Search the list contract by exact ObjectId so preflight and verification
  // see the same complete media snapshot that produced the plan.
  const url = new URL("/offer", `${apiBaseUrl.replace(/\/+$/, "")}/`);
  url.searchParams.set("page", "1");
  url.searchParams.set("limit", "10");
  url.searchParams.set("search", String(id));
  const body = await fetchJson(url, {}, fetchImpl);
  const matches = Array.isArray(body.data)
    ? body.data.filter((offer) => String(offer?._id) === String(id))
    : [];
  if (matches.length !== 1) {
    throw new Error(
      `Expected one live offer ${id}; production returned ${matches.length}`,
    );
  }
  return matches[0];
}

function archiveRefFor(offer, variant) {
  if (variant === "logo") {
    return (
      trimUrl(offer.logo_desktop) ||
      trimUrl(offer.logo_mobile) ||
      trimUrl(offer.logo_circle) ||
      trimUrl(offer.logo)
    );
  }
  return (
    trimUrl(offer.banner) ||
    trimUrl(offer.banner_mobile) ||
    trimUrl(offer.logo_circle)
  );
}

function readableMediaUrl(ref, variant) {
  if (!ref) return null;
  if (/^https?:\/\//i.test(ref)) return ref;
  if (/^[A-Za-z0-9_-]{10,}$/.test(ref)) {
    const width = variant === "banner" ? 1200 : 640;
    return `https://drive.google.com/thumbnail?id=${encodeURIComponent(ref)}&sz=w${width}`;
  }
  return null;
}

function mediaExtension(contentType) {
  if (/png/i.test(contentType)) return "png";
  if (/jpe?g/i.test(contentType)) return "jpg";
  if (/webp/i.test(contentType)) return "webp";
  if (/gif/i.test(contentType)) return "gif";
  return "bin";
}

async function archiveMediaRef({ ref, variant, directory, fetchImpl = fetch }) {
  const url = readableMediaUrl(ref, variant);
  if (!url) return { error: ref ? "unsupported-ref" : "empty-ref", path: null };
  try {
    const response = await fetchImpl(url);
    const contentType = response.headers.get("content-type") || "";
    if (!response.ok || !contentType.toLowerCase().startsWith("image/")) {
      return {
        error: `unreadable-${response.status}-${contentType || "unknown"}`,
        path: null,
      };
    }
    const destination = path.join(
      directory,
      `${variant}.${mediaExtension(contentType)}`,
    );
    await fs.writeFile(destination, Buffer.from(await response.arrayBuffer()), {
      mode: 0o600,
    });
    return { error: null, path: destination };
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : String(error),
      path: null,
    };
  }
}

async function readStdinCookie() {
  if (process.stdin.isTTY) {
    throw new Error(
      "Mutating mode requires the encrypted admin session cookie on stdin",
    );
  }
  process.stdin.setEncoding("utf8");
  let value = "";
  for await (const chunk of process.stdin) value += chunk;
  const secret = value.trim();
  if (!secret) throw new Error("Admin session cookie was empty");
  if (/[\r\n]/.test(secret)) throw new Error("Admin session cookie is invalid");
  return secret.includes("=")
    ? secret
    : `__Secure-next-auth.session-token=${secret}`;
}

async function ensureRunDirectory(runDir) {
  const target =
    runDir ||
    path.join(
      os.homedir(),
      ".gogocash",
      "brand-media-sync",
      new Date().toISOString().replace(/[:.]/g, "-"),
    );
  await fs.mkdir(target, { recursive: true, mode: 0o700 });
  await fs.chmod(target, 0o700);
  return path.resolve(target);
}

async function assertFreshRunArtifacts(filePaths) {
  for (const filePath of filePaths) {
    try {
      await fs.access(filePath);
      throw new Error(
        `Run directory already contains ${path.basename(filePath)}; use --resume instead`,
      );
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
  }
}

async function writeJson(filePath, value) {
  const temporary = `${filePath}.tmp`;
  await fs.writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, {
    mode: 0o600,
  });
  await fs.rename(temporary, filePath);
}

async function appendJsonLine(filePath, value) {
  await fs.appendFile(filePath, `${JSON.stringify(value)}\n`, {
    mode: 0o600,
  });
}

async function readJson(filePath) {
  return JSON.parse(await fs.readFile(filePath, "utf8"));
}

async function readJsonLines(filePath) {
  try {
    return (await fs.readFile(filePath, "utf8"))
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }
}

/** The customer app renders an initials tile and no cover for this offer. */
function hasMissingMedia(offer) {
  return !trimUrl(offer.logo) || !trimUrl(offer.banner);
}

export function publicClassification(classification) {
  const simplify = (entry) => ({
    offerId: String(entry.offer._id),
    offerName: entry.offer.offer_name_display || entry.offer.offer_name,
    ...(entry.asset ? { assetSlug: entry.asset.slug } : {}),
    ...(entry.candidateSlugs ? { candidateSlugs: entry.candidateSlugs } : {}),
    ...(entry.reason ? { reason: entry.reason } : {}),
    ...(hasMissingMedia(entry.offer) ? { missingMedia: true } : {}),
  });
  return Object.fromEntries(
    Object.entries(classification).map(([key, entries]) => [
      key,
      entries.map(simplify),
    ]),
  );
}

function managedMediaUrl(value) {
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      url.hostname !== "drive.google.com" &&
      !/^[A-Za-z0-9_-]{10,}$/.test(value)
    );
  } catch {
    return false;
  }
}

async function probeImage(url, fetchImpl = fetch) {
  const response = await fetchImpl(url, {
    headers: { Range: "bytes=0-1023" },
  });
  const contentType = response.headers.get("content-type") || "";
  if (
    ![200, 206].includes(response.status) ||
    !contentType.toLowerCase().startsWith("image/")
  ) {
    throw new Error(
      `Media probe failed ${response.status} ${contentType || "unknown"}: ${url}`,
    );
  }
  await response.body?.cancel();
}

export function assertMirroredMedia(offer) {
  const logo = trimUrl(offer.logo_desktop);
  const banner = trimUrl(offer.banner);
  if (!managedMediaUrl(logo) || !managedMediaUrl(banner)) {
    throw new Error(
      `Offer ${offer._id} did not return managed HTTPS media URLs`,
    );
  }
  // Admin uploads and the Brand-projected /offer contract both mirror the
  // square logo into logo_circle; only banner_mobile carries the cover.
  for (const field of ["logo", "logo_mobile", "logo_circle"]) {
    if (trimUrl(offer[field]) !== logo) {
      throw new Error(`Offer ${offer._id} did not mirror ${field}`);
    }
  }
  if (trimUrl(offer.banner_mobile) !== banner) {
    throw new Error(`Offer ${offer._id} did not mirror banner_mobile`);
  }
  return { logo, banner };
}

function expectedUploadedMedia(verificationState) {
  if (!verificationState) return null;
  const snapshot = verificationState.uploaded || verificationState;
  const logo = trimUrl(snapshot.logo_desktop);
  const banner = trimUrl(snapshot.banner);
  if (!logo || !banner) {
    throw new Error("Admin upload response omitted expected media URLs");
  }
  return { logo, banner };
}

async function verifyUploadedOffer(
  target,
  apiBaseUrl,
  verificationState,
  fetchImpl = fetch,
) {
  const expected = expectedUploadedMedia(verificationState);
  let lastError;
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    try {
      const offer = await fetchOffer(
        apiBaseUrl,
        String(target.offer._id),
        fetchImpl,
      );
      const media = assertMirroredMedia(offer);
      if (
        expected &&
        (media.logo !== expected.logo || media.banner !== expected.banner)
      ) {
        throw new Error(
          `Offer ${offer._id} media changed after upload; refusing verification`,
        );
      }
      await probeImage(media.logo, fetchImpl);
      await probeImage(media.banner, fetchImpl);
      return offerSnapshot(offer);
    } catch (error) {
      lastError = error;
      if (attempt < 5) {
        await new Promise((resolve) => setTimeout(resolve, attempt * 500));
      }
    }
  }
  throw lastError;
}

async function verifyProtectedOffers(entries, apiBaseUrl, fetchImpl = fetch) {
  for (const entry of entries) {
    const current = await fetchOffer(
      apiBaseUrl,
      String(entry.offer._id),
      fetchImpl,
    );
    assertSameSnapshot(entry.offer, current);
    const media = assertMirroredMedia(current);
    await probeImage(media.logo, fetchImpl);
    await probeImage(media.banner, fetchImpl);
  }
}

async function uploadTarget({
  target,
  adminBaseUrl,
  cookie,
  logoPath = target.asset.logoPath,
  bannerPath = target.asset.bannerPath,
  fetchImpl = fetch,
}) {
  const [logo, banner] = await Promise.all([
    readPlannedSource(
      logoPath,
      target.asset.logoSource,
      `${target.asset.slug} logo`,
    ),
    readPlannedSource(
      bannerPath,
      target.asset.bannerSource,
      `${target.asset.slug} banner`,
    ),
  ]);
  const form = buildMediaFormData({
    logo,
    banner,
    logoName: `${target.asset.slug}-logo.png`,
    bannerName: `${target.asset.slug}-banner.png`,
  });
  const url = new URL(
    `/api/backend/admin/update-offer/${encodeURIComponent(target.offer._id)}`,
    `${adminBaseUrl.replace(/\/+$/, "")}/`,
  );
  return unwrapOffer(
    await fetchJson(
      url,
      {
        body: form,
        headers: { Cookie: cookie },
        method: "PATCH",
      },
      fetchImpl,
    ),
  );
}

async function buildDependencies({
  adminBaseUrl,
  apiBaseUrl,
  cookie,
  runDir,
  journalPath,
  beforePath,
}) {
  return {
    preflightOffer: async (target, prior) => {
      const current = await fetchOffer(apiBaseUrl, String(target.offer._id));
      const expected =
        prior?.status === "rollback_verified" ? prior.after : target.offer;
      assertSameSnapshot(expected, current);
      return current;
    },
    archiveExisting: async (target, current) => {
      const offerId = String(target.offer._id);
      const directory = path.join(runDir, "before", offerId);
      await fs.mkdir(directory, { recursive: true, mode: 0o700 });
      const [logo, banner] = await Promise.all([
        archiveMediaRef({
          ref: archiveRefFor(current, "logo"),
          variant: "logo",
          directory,
        }),
        archiveMediaRef({
          ref: archiveRefFor(current, "banner"),
          variant: "banner",
          directory,
        }),
      ]);
      const record = {
        offerId,
        snapshot: offerSnapshot(current),
        archivedLogoPath: logo.path,
        archivedBannerPath: banner.path,
        archiveErrors: {
          logo: logo.error,
          banner: banner.error,
        },
      };
      await appendJsonLine(beforePath, record);
      const archiveFailures = [
        ["logo", logo],
        ["banner", banner],
      ].filter(
        ([, archived]) => archived.error && archived.error !== "empty-ref",
      );
      if (archiveFailures.length > 0) {
        throw new Error(
          `Rollback archive is incomplete for offer ${offerId}: ` +
            archiveFailures
              .map(([variant, archived]) => `${variant}=${archived.error}`)
              .join(", "),
        );
      }
      return record;
    },
    uploadOffer: async (target) =>
      offerSnapshot(
        await uploadTarget({
          target,
          adminBaseUrl,
          cookie,
        }),
      ),
    verifyOffer: async (target, verificationState) =>
      verifyUploadedOffer(target, apiBaseUrl, verificationState),
    batchCheckpoint: async ({ completed, processed, skipped, total }) => {
      console.log(
        `[brand-media-sync] batch checkpoint ${completed}/${total} ` +
          `(processed=${processed}, skipped=${skipped})`,
      );
    },
    journal: async (record) =>
      appendJsonLine(journalPath, {
        ...record,
        at: new Date().toISOString(),
      }),
  };
}

async function executeRollback({ args, cookie, journalPath, beforePath }) {
  const [before, journalRecords] = await Promise.all([
    readJsonLines(beforePath),
    readJsonLines(journalPath),
  ]);
  const targets = buildRollbackTargets({
    before,
    journalState: latestJournalState(journalRecords),
    onlyOfferId: args.onlyOfferId,
  });
  // Validate every archive before the first production request.
  for (const target of targets) {
    await Promise.all([
      fs.access(target.archivedLogoPath),
      fs.access(target.archivedBannerPath),
    ]);
  }
  for (const target of targets) {
    const offer = await fetchOffer(args.apiBaseUrl, target.offerId);
    const rollbackTarget = {
      offer,
      asset: {
        slug: `rollback-${target.offerId}`,
        logoPath: target.archivedLogoPath,
        bannerPath: target.archivedBannerPath,
      },
    };
    const uploaded = offerSnapshot(
      await uploadTarget({
        target: rollbackTarget,
        adminBaseUrl: args.adminBaseUrl,
        cookie,
        logoPath: target.archivedLogoPath,
        bannerPath: target.archivedBannerPath,
      }),
    );
    const after = await verifyUploadedOffer(rollbackTarget, args.apiBaseUrl, {
      uploaded,
    });
    await appendJsonLine(journalPath, {
      at: new Date().toISOString(),
      offerId: target.offerId,
      status: "rollback_verified",
      after,
    });
  }
  return { planned: targets.length, processed: targets.length, skipped: 0 };
}

function printSummary({ args, classification, runDir, targets, result }) {
  console.log(`[brand-media-sync] mode=${args.mode}`);
  console.log(`[brand-media-sync] run=${runDir}`);
  if (classification) {
    console.table({
      live: Object.values(classification).reduce(
        (sum, entries) => sum + entries.length,
        0,
      ),
      update: classification.update.length,
      protected: classification.protected.length,
      unmatched: classification.unmatched.length,
      ambiguous: classification.ambiguous.length,
      missingMedia: Object.values(classification)
        .flat()
        .filter((entry) => hasMissingMedia(entry.offer)).length,
      missingMediaNoAsset: classification.unmatched.filter((entry) =>
        hasMissingMedia(entry.offer),
      ).length,
      selected: targets.length,
    });
  }
  if (result) console.table(result);
}

export async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  const runDir = await ensureRunDirectory(args.runDir);
  const classificationPath = path.join(runDir, "classification.json");
  const planPath = path.join(runDir, "plan.json");
  const metadataPath = path.join(runDir, "run.json");
  const assetInventoryPath = path.join(runDir, "asset-inventory.json");
  const journalPath = path.join(runDir, "journal.jsonl");
  const beforePath = path.join(runDir, "before.jsonl");
  if (args.mode === "apply" || args.mode === "dry-run") {
    await assertFreshRunArtifacts([
      classificationPath,
      planPath,
      metadataPath,
      journalPath,
      beforePath,
      assetInventoryPath,
      path.join(runDir, "summary.json"),
    ]);
  }

  if (args.mode === "rollback") {
    const cookie = await readStdinCookie();
    const result = await executeRollback({
      args,
      cookie,
      journalPath,
      beforePath,
    });
    printSummary({ args, runDir, targets: [], result });
    return result;
  }

  let classification;
  let targets;
  let journalRecords = await readJsonLines(journalPath);
  if (args.mode === "resume") {
    const [planTargets, metadata] = await Promise.all([
      readJson(planPath),
      readJson(metadataPath),
    ]);
    const selection = selectResumeTargets({
      targets: planTargets,
      metadata,
      journalRecords,
      onlyAsset: args.onlyAsset,
    });
    targets = selection.targets;
    if (selection.shouldUnlock) {
      const unlock = {
        at: new Date().toISOString(),
        status: "rollout_unlocked",
      };
      await appendJsonLine(journalPath, unlock);
      journalRecords = [...journalRecords, unlock];
    }
  } else {
    const [assetSource, offers] = await Promise.all([
      args.assetRoot
        ? loadDriveAssetCatalog(args.assetRoot)
        : readJson(DEFAULT_MANIFEST_PATH).then((manifest) => ({
            assetRoot: null,
            assets: buildAssetCatalog(manifest),
            unpairedCovers: [],
            unpairedLogos: [],
          })),
      fetchLiveOffers(args.apiBaseUrl),
    ]);
    classification = classifyOffers({
      assets: assetSource.assets,
      offers,
    });
    const planTargets = classification.update;
    targets = args.canary ? selectCanaryTargets(planTargets) : planTargets;
    await Promise.all([
      writeJson(classificationPath, publicClassification(classification)),
      writeJson(assetInventoryPath, assetSource),
      writeJson(planPath, planTargets),
      writeJson(metadataPath, {
        canaryOfferIds: args.canary
          ? targets.map((target) => String(target.offer._id))
          : [],
        createdAt: new Date().toISOString(),
        fullTargetCount: planTargets.length,
        assetRoot: assetSource.assetRoot,
        mode: args.mode,
        version: 1,
      }),
    ]);
    if (args.mode === "apply") {
      await verifyProtectedOffers(classification.protected, args.apiBaseUrl);
    }
  }

  const cookie = MUTATING_MODES.has(args.mode) ? await readStdinCookie() : null;
  const dependencies =
    args.mode === "dry-run"
      ? {
          archiveExisting: async () => {},
          journal: async () => {},
          preflightOffer: async () => {},
          uploadOffer: async () => {},
          verifyOffer: async () => {},
        }
      : await buildDependencies({
          adminBaseUrl: args.adminBaseUrl,
          apiBaseUrl: args.apiBaseUrl,
          cookie,
          runDir,
          journalPath,
          beforePath,
        });
  const result = await executeTargets({
    mode: args.mode,
    targets,
    journalState: latestJournalState(journalRecords),
    dependencies,
  });
  await writeJson(path.join(runDir, "summary.json"), {
    completedAt: new Date().toISOString(),
    mode: args.mode,
    result,
  });
  printSummary({ args, classification, runDir, targets, result });
  return result;
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (invokedPath === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(
      `[brand-media-sync] fatal: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    process.exitCode = 1;
  });
}
