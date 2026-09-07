import {
  BANNER_SLOT_IDS,
  type BannerData,
  type BannerRequestForm,
  type BannerSlotId,
} from "@/types/banner";

/** Absent, unknown or legacy values all mean the pasted-URL behaviour. */
function readLinkKind(value: unknown): string {
  return value === "app" ? "app" : "external";
}

function emptyBannerRequestForm(slot: BannerSlotId): BannerRequestForm {
  return {
    image_1: null,
    image_2: null,
    image_3: null,
    image_4: null,
    image_5: null,
    link_1: "",
    link_2: "",
    link_3: "",
    link_4: "",
    link_5: "",
    link_kind_1: "external",
    link_kind_2: "external",
    link_kind_3: "external",
    link_kind_4: "external",
    link_kind_5: "external",
    enabled_1: true,
    enabled_2: true,
    enabled_3: true,
    enabled_4: true,
    enabled_5: true,
    start_date_1: "",
    start_date_2: "",
    start_date_3: "",
    start_date_4: "",
    start_date_5: "",
    end_date_1: "",
    end_date_2: "",
    end_date_3: "",
    end_date_4: "",
    end_date_5: "",
    end_forever_1: true,
    end_forever_2: true,
    end_forever_3: true,
    end_forever_4: true,
    end_forever_5: true,
    id: String(slot),
  };
}

/** Hydrate the edit modal for one slot; works when GET returns null (no doc yet). */
export function buildBannerSlotFormState(
  bannerData: BannerData | undefined | null,
  slot: BannerSlotId,
): BannerRequestForm {
  if (!bannerData) {
    return emptyBannerRequestForm(slot);
  }

  return {
    image_1: bannerData.image_1 || null,
    image_2: bannerData.image_2 || null,
    image_3: bannerData.image_3 || null,
    image_4: bannerData.image_4 || null,
    image_5: bannerData.image_5 || null,
    link_1: bannerData.link_1 || "",
    link_2: bannerData.link_2 || "",
    link_3: bannerData.link_3 || "",
    link_4: bannerData.link_4 || "",
    link_5: bannerData.link_5 || "",
    /*
     * #1412 follow-up — carry the destination discriminator back into the form.
     *
     * This used to be dropped, so reopening a slot saved as an in-app
     * destination showed "Paste outside link" with an empty box: the admin's
     * choice looked like it had been thrown away. Anything that is not
     * literally `app` reads as `external`, which is both the schema default and
     * every banner saved before #1412 shipped.
     */
    link_kind_1: readLinkKind(bannerData.link_kind_1),
    link_kind_2: readLinkKind(bannerData.link_kind_2),
    link_kind_3: readLinkKind(bannerData.link_kind_3),
    link_kind_4: readLinkKind(bannerData.link_kind_4),
    link_kind_5: readLinkKind(bannerData.link_kind_5),
    enabled_1:
      typeof bannerData.enabled_1 === "boolean" ? bannerData.enabled_1 : true,
    enabled_2:
      typeof bannerData.enabled_2 === "boolean" ? bannerData.enabled_2 : true,
    enabled_3:
      typeof bannerData.enabled_3 === "boolean" ? bannerData.enabled_3 : true,
    enabled_4:
      typeof bannerData.enabled_4 === "boolean" ? bannerData.enabled_4 : true,
    enabled_5:
      typeof bannerData.enabled_5 === "boolean" ? bannerData.enabled_5 : true,
    start_date_1: bannerData.start_date_1 || "",
    start_date_2: bannerData.start_date_2 || "",
    start_date_3: bannerData.start_date_3 || "",
    start_date_4: bannerData.start_date_4 || "",
    start_date_5: bannerData.start_date_5 || "",
    end_date_1: bannerData.end_date_1 || "",
    end_date_2: bannerData.end_date_2 || "",
    end_date_3: bannerData.end_date_3 || "",
    end_date_4: bannerData.end_date_4 || "",
    end_date_5: bannerData.end_date_5 || "",
    end_forever_1: !String(bannerData.end_date_1 || "").trim(),
    end_forever_2: !String(bannerData.end_date_2 || "").trim(),
    end_forever_3: !String(bannerData.end_date_3 || "").trim(),
    end_forever_4: !String(bannerData.end_date_4 || "").trim(),
    end_forever_5: !String(bannerData.end_date_5 || "").trim(),
    id: String(slot),
  };
}

function parseSlotId(value: string): BannerSlotId | null {
  const numeric = Number(value);
  return BANNER_SLOT_IDS.includes(numeric as BannerSlotId)
    ? (numeric as BannerSlotId)
    : null;
}

export function buildBannerSlotFormData(
  form: BannerRequestForm,
): FormData | null {
  const slot = parseSlotId(form.id);
  if (!slot) return null;

  const formData = new FormData();
  const linkKey = `link_${slot}` as const;
  const linkKindKey = `link_kind_${slot}` as const;
  const enabledKey = `enabled_${slot}` as const;
  const startDateKey = `start_date_${slot}` as const;
  const endDateKey = `end_date_${slot}` as const;
  const endForeverKey = `end_forever_${slot}` as const;
  const imageKey = `image_${slot}` as const;

  formData.append(linkKey, String(form[linkKey] ?? ""));
  /*
   * #1412 follow-up — always send the discriminator, both values.
   *
   * It used to be sent only for `app`, on the reasoning that absent means
   * `external` server-side. That holds for a brand-new document, where the
   * schema default applies, but not for an existing one: a slot already stored
   * as `app` and then switched back to a pasted URL kept its stale `app` kind,
   * and the app would try to route to a URL. Sending it explicitly makes the
   * saved kind always match what the admin is looking at.
   */
  formData.append(linkKindKey, readLinkKind(form[linkKindKey]));
  formData.append(enabledKey, String(form[enabledKey] ?? true));
  formData.append(startDateKey, String(form[startDateKey] ?? ""));
  formData.append(
    endDateKey,
    form[endForeverKey] ? "" : String(form[endDateKey] ?? ""),
  );

  const image = form[imageKey];
  if (image instanceof File) {
    formData.append(imageKey, image);
  }

  return formData;
}

/** Empty a single slot (image, link, schedule) without touching other slots. */
export function buildBannerClearSlotFormData(slot: BannerSlotId): FormData {
  const formData = new FormData();
  formData.append(`link_${slot}`, "");
  // Clearing a slot returns it to a plain empty external link.
  formData.append(`link_kind_${slot}`, "external");
  formData.append(`enabled_${slot}`, "false");
  formData.append(`start_date_${slot}`, "");
  formData.append(`end_date_${slot}`, "");
  formData.append(`clear_image_${slot}`, "true");
  return formData;
}
