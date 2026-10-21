import assert from "node:assert/strict";
import test from "node:test";

import {
  APPROVED_LAZADA_OFFER_ID,
  assertMirroredMedia,
  buildAssetCatalog,
  buildDriveAssetCatalog,
  buildMediaFormData,
  buildRollbackTargets,
  classifyOffers,
  executeTargets,
  fetchOffer,
  latestJournalState,
  normalizeBrandName,
  parseArgs,
  publicClassification,
  selectCanaryTargets,
  selectResumeTargets,
  verifySourceFingerprint,
} from "./sync-live-brand-media.mjs";

function completeManifest(...rows) {
  return rows.flatMap(({ brand, slug }) => [
    {
      brand,
      slug,
      category: "logo-circle",
      relativePath: `docs/assets/brand-logos/${slug}/logo-circle/logo.png`,
    },
    {
      brand,
      slug,
      category: "shop-page-banner",
      relativePath: `docs/assets/brand-logos/${slug}/shop-page-banner/logo.png`,
    },
  ]);
}

function offer(patch = {}) {
  return {
    _id: "offer-1",
    offer_name: "Acme TH - CPS",
    offer_name_display: "Acme (TH)",
    disabled: false,
    status: "approved",
    logo_desktop: "old-logo",
    logo_mobile: "old-logo",
    banner: "old-banner",
    banner_mobile: "old-banner",
    ...patch,
  };
}

test("parseArgs defaults to dry-run and keeps every mutating mode explicit", () => {
  assert.deepEqual(parseArgs([]), {
    adminBaseUrl: "https://admin.gogocash.co",
    apiBaseUrl: "https://api.gogocash.co",
    assetRoot: undefined,
    canary: false,
    mode: "dry-run",
    onlyAsset: undefined,
    onlyOfferId: undefined,
    runDir: undefined,
  });
  assert.equal(parseArgs(["--apply", "--canary"]).mode, "apply");
  assert.equal(
    parseArgs(["--asset-root=/private/drive-download"]).assetRoot,
    "/private/drive-download",
  );
  assert.throws(
    () => parseArgs(["--apply"]),
    /must start with --apply --canary/,
  );
  assert.equal(parseArgs(["--resume=/private/run"]).mode, "resume");
  assert.equal(parseArgs(["--rollback=/private/run"]).mode, "rollback");
  assert.throws(
    () => parseArgs(["--apply", "--rollback=/private/run"]),
    /Choose exactly one mutating mode/,
  );
  assert.throws(
    () => parseArgs(["--resume=/private/run", "--canary"]),
    /canary is only valid with --apply/,
  );
  assert.throws(
    () =>
      parseArgs([
        "--resume=/private/run",
        "--asset-root=/private/drive-download",
      ]),
    /asset-root is only valid/,
  );
  assert.equal(
    parseArgs(["--resume=/private/run", "--only-asset=tiktok_shop"]).onlyAsset,
    "tiktok_shop",
  );
  assert.throws(
    () => parseArgs(["--apply", "--canary", "--only-asset=tiktok_shop"]),
    /only-asset is only valid with --resume/,
  );
});

test("Drive catalog pairs authoritative files and reports unresolved exceptions", () => {
  const result = buildDriveAssetCatalog({
    assetRoot: "/private/drive-download",
    logoFiles: [
      "Logo=AppSumo.png",
      "Logo=Klook.png",
      "Logo=PowerBuy.png",
      "Logo=Super Sport.png",
      "Logo=True TH - CPS + CPA.png",
      "Logo=Unipin.png",
    ],
    coverFiles: [
      "Klook.png",
      "Logo Banner for Shop Page.png",
      "PowerBuy.png",
      "Super Sport.png",
      "UnipinUnipin.png",
      "true.png",
    ],
  });

  assert.deepEqual(
    result.assets.map((asset) => asset.slug),
    ["klook", "powerbuy", "super_sport", "true", "unipin"],
  );
  assert.ok(
    result.assets
      .find((asset) => asset.slug === "klook")
      .keys.includes("klook_travel"),
  );
  assert.ok(
    result.assets
      .find((asset) => asset.slug === "super_sport")
      .keys.includes("supersports"),
  );
  assert.ok(
    result.assets
      .find((asset) => asset.slug === "powerbuy")
      .keys.includes("power_buy"),
  );
  assert.deepEqual(result.unpairedLogos, ["Logo=AppSumo.png"]);
  assert.deepEqual(result.unpairedCovers, ["Logo Banner for Shop Page.png"]);
  assert.equal(
    result.assets.find((asset) => asset.slug === "unipin").bannerPath,
    "/private/drive-download/Cover/UnipinUnipin.png",
  );
});

test("checked-in manifest catalog applies the same brand aliases as Drive assets", () => {
  const assets = buildAssetCatalog(
    completeManifest({ brand: "Super Sport", slug: "super_sport" }),
  );

  assert.deepEqual(assets[0].keys.sort(), ["super_sport", "supersports"]);
  assert.equal(
    classifyOffers({
      offers: [
        offer({ offer_name: "Supersports", offer_name_display: "Supersports" }),
      ],
      assets,
    }).update[0].asset.slug,
    "super_sport",
  );
});

test("Drive catalog refuses normalized duplicate filenames", () => {
  assert.throws(
    () =>
      buildDriveAssetCatalog({
        assetRoot: "/private/drive-download",
        logoFiles: ["Logo=HP.png", "Logo=hp.png"],
        coverFiles: ["HP.png"],
      }),
    /duplicate normalized logo name "hp"/,
  );
});

test("Drive source fingerprints stop an upload when bytes drift after planning", () => {
  const bytes = Buffer.from("authoritative-drive-image");
  const expected = {
    bytes: bytes.length,
    sha256: "b994c7d17ce8b3507efef606f4e7e05787629f850f57ce42f931cbd20593893b",
  };

  assert.doesNotThrow(() =>
    verifySourceFingerprint(bytes, expected, "Swarovski banner"),
  );
  assert.throws(
    () =>
      verifySourceFingerprint(
        Buffer.from("changed-drive-image"),
        expected,
        "Swarovski banner",
      ),
    /Swarovski banner changed after planning/,
  );
});

test("normalization strips affiliate and country suffixes without losing brand punctuation", () => {
  assert.equal(normalizeBrandName("Trip.com (TH) - CPS"), "tripcom");
  assert.equal(normalizeBrandName("Lotus's MY - CPA"), "lotuss");
  assert.equal(
    normalizeBrandName("Charles & Keith (SG) CPS"),
    "charles_and_keith",
  );
  assert.equal(normalizeBrandName("Lazada Talent (TH)"), "lazada");
});

test("generic SHEIN and Taobao assets win over qualified alternatives", () => {
  const manifest = completeManifest(
    { brand: "SHEIN", slug: "shein" },
    { brand: "SHEIN Global", slug: "shein_global" },
    { brand: "Taobao", slug: "taobao" },
    { brand: "Taobao Deeplinkable", slug: "taobao_deeplinkable" },
  );
  const result = classifyOffers({
    assets: buildAssetCatalog(manifest),
    offers: [
      offer({
        _id: "shein-th",
        offer_name: "Shein - CPS",
        offer_name_display: "Shein",
      }),
      offer({
        _id: "taobao-th",
        offer_name: "Taobao TH - CPS",
        offer_name_display: "Taobao",
      }),
    ],
  });

  assert.deepEqual(
    result.update.map((entry) => [entry.offer._id, entry.asset.slug]),
    [
      ["shein-th", "shein"],
      ["taobao-th", "taobao"],
    ],
  );
  assert.equal(result.ambiguous.length, 0);
});

test("one core asset is applied to every regional offer variant", () => {
  const assets = buildAssetCatalog(
    completeManifest({ brand: "Adidas", slug: "adidas" }),
  );
  const result = classifyOffers({
    assets,
    offers: [
      offer({
        _id: "adidas-th",
        offer_name: "Adidas TH - CPS",
        offer_name_display: "Adidas",
      }),
      offer({
        _id: "adidas-sg",
        offer_name: "Adidas SG - CPS",
        offer_name_display: "Adidas (SG)",
      }),
    ],
  });

  assert.deepEqual(
    result.update.map((entry) => entry.offer._id),
    ["adidas-sg", "adidas-th"],
  );
  assert.ok(result.update.every((entry) => entry.asset.slug === "adidas"));
});

test("multiple qualified assets without a generic remain ambiguous", () => {
  const assets = buildAssetCatalog(
    completeManifest(
      { brand: "Acme Thailand", slug: "acme_th" },
      { brand: "Acme Singapore", slug: "acme_singapore" },
    ),
  );
  const result = classifyOffers({
    assets,
    offers: [
      offer({
        offer_name: "Acme Global - CPS",
        offer_name_display: "Acme",
      }),
    ],
  });

  assert.equal(result.update.length, 0);
  assert.equal(result.ambiguous.length, 1);
  assert.deepEqual(result.ambiguous[0].candidateSlugs, [
    "acme_singapore",
    "acme_th",
  ]);
});

test("the approved Lazada offer is protected while other Lazada rows update", () => {
  const assets = buildAssetCatalog(
    completeManifest({ brand: "Lazada", slug: "lazada" }),
  );
  const result = classifyOffers({
    assets,
    offers: [
      offer({
        _id: APPROVED_LAZADA_OFFER_ID,
        offer_name: "Lazada - CPS",
        offer_name_display: "Lazada",
      }),
      offer({
        _id: "legacy-lazada",
        offer_name: "Lazada B2B (TH)",
        offer_name_display: "Lazada (TH)",
      }),
    ],
  });

  assert.deepEqual(
    result.protected.map((entry) => entry.offer._id),
    [APPROVED_LAZADA_OFFER_ID],
  );
  assert.deepEqual(
    result.update.map((entry) => entry.offer._id),
    ["legacy-lazada"],
  );
});

test("dry-run accounts for every offer without invoking mutation dependencies", async () => {
  const targets = [
    {
      offer: offer(),
      asset: {
        slug: "acme",
        logoPath: "/assets/acme-logo.png",
        bannerPath: "/assets/acme-banner.png",
      },
    },
  ];
  let calls = 0;
  const result = await executeTargets({
    mode: "dry-run",
    targets,
    dependencies: {
      archiveExisting: async () => calls++,
      journal: async () => calls++,
      preflightOffer: async () => calls++,
      uploadOffer: async () => calls++,
      verifyOffer: async () => calls++,
    },
  });

  assert.deepEqual(result, { planned: 1, processed: 0, skipped: 0 });
  assert.equal(calls, 0);
});

test("single-offer reads use the complete public list contract and exact id", async () => {
  const calls = [];
  const found = offer({ _id: "offer-exact", banner: "wide-banner" });
  const result = await fetchOffer(
    "https://api.example.test",
    "offer-exact",
    async (url) => {
      calls.push(String(url));
      return new Response(
        JSON.stringify({
          page: 1,
          limit: 10,
          total: 1,
          totalPages: 1,
          data: [found],
        }),
        { headers: { "Content-Type": "application/json" } },
      );
    },
  );

  assert.equal(result.banner, "wide-banner");
  assert.match(calls[0], /\/offer\?/);
  assert.match(calls[0], /search=offer-exact/);
});

test("multipart body contains only the two admin media fields", () => {
  const form = buildMediaFormData({
    logo: Buffer.from("logo"),
    banner: Buffer.from("banner"),
    logoName: "acme-logo.png",
    bannerName: "acme-banner.png",
  });

  assert.deepEqual([...form.keys()], ["logo_desktop", "banner"]);
  assert.equal(form.get("logo_mobile"), null);
  assert.equal(form.get("logo_circle"), null);
});

test("resume skips verified offers and verifies an uploaded offer without re-uploading", async () => {
  const targets = [
    {
      offer: offer({ _id: "verified" }),
      asset: { slug: "acme", logoPath: "logo", bannerPath: "banner" },
    },
    {
      offer: offer({ _id: "uploaded" }),
      asset: { slug: "acme", logoPath: "logo", bannerPath: "banner" },
    },
  ];
  const journalRecords = [
    { offerId: "verified", status: "verified" },
    { offerId: "uploaded", status: "uploaded" },
  ];
  let uploads = 0;
  let verifies = 0;
  const result = await executeTargets({
    mode: "resume",
    targets,
    journalState: latestJournalState(journalRecords),
    dependencies: {
      archiveExisting: async () => {
        throw new Error("resume should not archive completed stages");
      },
      journal: async () => {},
      preflightOffer: async () => {
        throw new Error("resume should not preflight an uploaded offer");
      },
      uploadOffer: async () => uploads++,
      verifyOffer: async () => verifies++,
    },
  });

  assert.deepEqual(result, { planned: 2, processed: 1, skipped: 1 });
  assert.equal(uploads, 0);
  assert.equal(verifies, 1);
});

test("resume reapplies a rollback-verified canary from its verified rollback snapshot", async () => {
  const target = {
    offer: offer({ _id: "rolled-back", logo_desktop: "original-logo" }),
    asset: { slug: "acme", logoPath: "logo", bannerPath: "banner" },
  };
  const rollbackSnapshot = offer({
    _id: "rolled-back",
    logo_desktop: "restored-managed-logo",
  });
  const journalState = latestJournalState([
    {
      offerId: "rolled-back",
      status: "rollback_verified",
      after: rollbackSnapshot,
    },
  ]);
  let receivedPrior;
  const result = await executeTargets({
    mode: "resume",
    targets: [target],
    journalState,
    dependencies: {
      archiveExisting: async () => ({ archived: true }),
      journal: async () => {},
      preflightOffer: async (_target, prior) => {
        receivedPrior = prior;
        return rollbackSnapshot;
      },
      uploadOffer: async () => ({ uploaded: true }),
      verifyOffer: async () => ({ verified: true }),
    },
  });

  assert.equal(receivedPrior.status, "rollback_verified");
  assert.deepEqual(result, { planned: 1, processed: 1, skipped: 0 });
});

test("resume stays on an incomplete canary and unlocks only after rollback rehearsal", () => {
  const targets = ["agoda", "adidas", "shopee", "remaining"].map((id) => ({
    offer: offer({ _id: id }),
    asset: { slug: id, logoPath: "logo", bannerPath: "banner" },
  }));
  const metadata = {
    mode: "apply",
    canaryOfferIds: ["agoda", "adidas", "shopee"],
  };
  const incomplete = selectResumeTargets({
    targets,
    metadata,
    journalRecords: [
      { offerId: "agoda", status: "verified" },
      { offerId: "adidas", status: "verified" },
    ],
  });
  assert.equal(incomplete.stage, "canary");
  assert.deepEqual(
    incomplete.targets.map((target) => target.offer._id),
    ["agoda", "adidas", "shopee"],
  );

  assert.throws(
    () =>
      selectResumeTargets({
        targets,
        metadata,
        journalRecords: metadata.canaryOfferIds.map((offerId) => ({
          offerId,
          status: "verified",
        })),
      }),
    /rehearse --rollback/,
  );

  const rehearsed = selectResumeTargets({
    targets,
    metadata,
    journalRecords: [
      { offerId: "agoda", status: "verified" },
      { offerId: "adidas", status: "verified" },
      { offerId: "shopee", status: "verified" },
      { offerId: "agoda", status: "rollback_verified" },
    ],
  });
  assert.equal(rehearsed.stage, "rollout");
  assert.equal(rehearsed.shouldUnlock, true);
  assert.equal(rehearsed.targets.length, 4);
});

test("targeted resume restores a rolled-back canary and selects only the requested asset", () => {
  const targets = [
    { offer: offer({ _id: "agoda" }), asset: { slug: "agoda" } },
    {
      offer: offer({ _id: "tiktok-a" }),
      asset: { slug: "tiktok_shop" },
    },
    {
      offer: offer({ _id: "tiktok-b" }),
      asset: { slug: "tiktok_shop" },
    },
    { offer: offer({ _id: "other" }), asset: { slug: "other" } },
  ];
  const result = selectResumeTargets({
    targets,
    metadata: {
      mode: "apply",
      canaryOfferIds: ["agoda"],
    },
    journalRecords: [{ offerId: "agoda", status: "rollback_verified" }],
    onlyAsset: "tiktok_shop",
  });

  assert.equal(result.stage, "rollout");
  assert.equal(result.shouldUnlock, true);
  assert.deepEqual(
    result.targets.map((entry) => entry.offer._id),
    ["agoda", "tiktok-a", "tiktok-b"],
  );
});

test("mutating runs checkpoint sequential work in batches of ten", async () => {
  const targets = Array.from({ length: 11 }, (_, index) => ({
    offer: offer({ _id: `verified-${index}` }),
    asset: { slug: "acme", logoPath: "logo", bannerPath: "banner" },
  }));
  const journalState = latestJournalState(
    targets.map((target) => ({
      offerId: target.offer._id,
      status: "verified",
    })),
  );
  const checkpoints = [];

  const result = await executeTargets({
    mode: "resume",
    targets,
    journalState,
    dependencies: {
      batchCheckpoint: async (checkpoint) => checkpoints.push(checkpoint),
    },
  });

  assert.deepEqual(result, { planned: 11, processed: 0, skipped: 11 });
  assert.deepEqual(
    checkpoints.map(({ completed, total }) => [completed, total]),
    [
      [10, 11],
      [11, 11],
    ],
  );
});

test("rollback refuses the entire plan when a verified target lacks archived media", () => {
  const journal = latestJournalState([
    { offerId: "offer-a", status: "verified" },
    { offerId: "offer-b", status: "verified" },
  ]);
  assert.throws(
    () =>
      buildRollbackTargets({
        before: [
          {
            offerId: "offer-a",
            archivedLogoPath: "/backup/a-logo.png",
            archivedBannerPath: "/backup/a-banner.png",
          },
          {
            offerId: "offer-b",
            archivedLogoPath: null,
            archivedBannerPath: "/backup/b-banner.png",
          },
        ],
        journalState: journal,
      }),
    /Rollback archive is incomplete for offer offer-b/,
  );
});

test("canary selection takes the lowest offer id for each required asset slug", () => {
  const targets = [
    ["agoda-z", "agoda"],
    ["agoda-a", "agoda"],
    ["adidas-a", "adidas"],
    ["shopee-a", "shopee_th"],
    ["trip-a", "tripcom"],
    ["sephora-a", "sephora_th"],
  ].map(([id, slug]) => ({
    offer: offer({ _id: id }),
    asset: { slug, logoPath: "logo", bannerPath: "banner" },
  }));

  assert.deepEqual(
    selectCanaryTargets(targets).map((target) => target.offer._id),
    ["agoda-a", "adidas-a", "shopee-a", "trip-a", "sephora-a"],
  );
});

test("verification accepts the square logo mirrored into logo_circle", () => {
  const logo = "https://media.gogocash.co/brands/acme/logo.webp";
  const banner = "https://media.gogocash.co/brand-banners/acme/banner.webp";
  const live = offer({
    logo,
    logo_desktop: logo,
    logo_mobile: logo,
    logo_circle: logo,
    banner,
    banner_mobile: banner,
  });

  assert.deepEqual(assertMirroredMedia(live), { logo, banner });
  assert.throws(
    () => assertMirroredMedia({ ...live, logo_circle: banner }),
    /did not mirror logo_circle/,
  );
});

test("dry-run report flags live offers that show no logo or cover", () => {
  const logo = "https://media.gogocash.co/brands/acme/logo.webp";
  const banner = "https://media.gogocash.co/brand-banners/acme/banner.webp";
  const report = publicClassification({
    ambiguous: [],
    protected: [],
    unmatched: [
      {
        offer: offer({ _id: "blank", logo: "", banner: "" }),
        reason: "no-asset-match",
      },
    ],
    update: [
      {
        offer: offer({ _id: "shown", logo, banner }),
        asset: { slug: "acme" },
      },
    ],
  });

  assert.equal(report.unmatched[0].missingMedia, true);
  assert.equal(report.update[0].missingMedia, undefined);
});

test("dry-run report flags an offer missing only its logo or only its cover", () => {
  const logo = "https://media.gogocash.co/brands/acme/logo.webp";
  const banner = "https://media.gogocash.co/brand-banners/acme/banner.webp";
  const report = publicClassification({
    ambiguous: [],
    protected: [],
    unmatched: [],
    update: [
      {
        offer: offer({ _id: "logo-only", logo, banner: "" }),
        asset: { slug: "acme" },
      },
      {
        offer: offer({ _id: "cover-only", logo: "", banner }),
        asset: { slug: "acme" },
      },
    ],
  });

  assert.deepEqual(
    report.update.map((entry) => [entry.offerId, entry.missingMedia]),
    [
      ["logo-only", true],
      ["cover-only", true],
    ],
  );
});

test("verification still refuses unmanaged media and any field that drifts from it", () => {
  const logo = "https://media.gogocash.co/brands/acme/logo.webp";
  const banner = "https://media.gogocash.co/brand-banners/acme/banner.webp";
  const live = offer({
    logo,
    logo_desktop: logo,
    logo_mobile: logo,
    logo_circle: logo,
    banner,
    banner_mobile: banner,
  });
  // The public API blanks media that is not on a trusted GoGo media origin
  // (trustedMediaUrl in apps/api/src/brand/brand-presentation.ts), so an
  // untrusted host reaches this check as "". Plain http, Drive links and bare
  // Drive ids are refused here too.
  for (const unmanaged of [
    "",
    "http://media.gogocash.co/brands/acme/logo.webp",
    "https://drive.google.com/thumbnail?id=1AbCdEfGhIjKlMnOp",
    "1AbCdEfGhIjKlMnOp",
  ]) {
    assert.throws(
      () =>
        assertMirroredMedia({
          ...live,
          logo: unmanaged,
          logo_desktop: unmanaged,
          logo_mobile: unmanaged,
          logo_circle: unmanaged,
        }),
      /did not return managed HTTPS media URLs/,
    );
    assert.throws(
      () =>
        assertMirroredMedia({
          ...live,
          banner: unmanaged,
          banner_mobile: unmanaged,
        }),
      /did not return managed HTTPS media URLs/,
    );
  }
  assert.throws(
    () =>
      assertMirroredMedia({
        ...live,
        logo_circle: "https://cdn.partner.example/acme/logo.webp",
      }),
    /did not mirror logo_circle/,
  );
  assert.throws(
    () =>
      assertMirroredMedia({
        ...live,
        banner_mobile: "https://cdn.partner.example/acme/banner.webp",
      }),
    /did not mirror banner_mobile/,
  );
});
