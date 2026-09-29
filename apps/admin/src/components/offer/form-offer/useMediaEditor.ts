import { useState } from "react";
import client from "@/lib/axios/client";
import { devError } from "@/lib/devConsole";
import toast from "react-hot-toast";
import { OfferRequestForm } from "@/types/api";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { multipartPostConfig } from "@/lib/multipartFormHeaders";
import type { OfferFormCore } from "./useOfferFormCore";

type Deps = Pick<
  OfferFormCore,
  "fetchOffers" | "form" | "setForm" | "setFormBaseline"
>;

/** Logo / banner edit state and the media upload save. */
export function useMediaEditor({
  fetchOffers,
  form,
  setForm,
  setFormBaseline,
}: Deps) {
  // Logos & media: read-only previews by default with its own Edit → Cancel/Save
  // (mirrors the Policy section). Save uploads only the image fields via an
  // independent partial PATCH, separate from the form-wide "Save changes".
  const [editingMedia, setEditingMedia] = useState(false);
  const [savingMedia, setSavingMedia] = useState(false);
  const [mediaSaveError, setMediaSaveError] = useState<string | null>(null);
  const [mediaSnapshot, setMediaSnapshot] = useState<Pick<
    OfferRequestForm,
    "logo_desktop" | "logo_mobile" | "logo_circle" | "banner" | "banner_mobile"
  > | null>(null);

  const beginEditMedia = () => {
    setMediaSnapshot({
      logo_desktop: form.logo_desktop,
      logo_mobile: form.logo_mobile,
      logo_circle: form.logo_circle,
      banner: form.banner,
      banner_mobile: form.banner_mobile,
    });
    setMediaSaveError(null);
    setEditingMedia(true);
  };

  const cancelEditMedia = () => {
    if (mediaSnapshot) {
      setForm((prev) => ({ ...prev, ...mediaSnapshot }));
    }
    setMediaSaveError(null);
    setEditingMedia(false);
  };

  const saveMediaEdit = async () => {
    if (!form.id) return;
    setSavingMedia(true);
    setMediaSaveError(null);
    try {
      const fd = new FormData();
      if (form.logo_desktop) fd.append("logo_desktop", form.logo_desktop);
      if (form.banner) fd.append("banner", form.banner);
      await client.patch(
        `/admin/update-offer/${form.id}`,
        fd,
        multipartPostConfig(),
      );
      // Re-baseline the image fields so the form-wide "Save changes" doesn't
      // re-flag these now-persisted uploads as dirty.
      setFormBaseline((prev) => ({
        ...prev,
        snapshot: {
          ...prev.snapshot,
          logo_desktop: form.logo_desktop,
          logo_mobile: form.logo_mobile,
          logo_circle: form.logo_circle,
          banner: form.banner,
          banner_mobile: form.banner_mobile,
        },
      }));
      setEditingMedia(false);
      fetchOffers();
      toast.success("Media updated successfully");
    } catch (err) {
      devError("Failed to update media:", err);
      const message = getApiErrorMessage(
        err,
        "Could not update media. Please try again, or contact an administrator if it continues.",
      );
      setMediaSaveError(message);
      toast.error(message);
    } finally {
      setSavingMedia(false);
    }
  };

  return {
    editingMedia,
    setEditingMedia,
    savingMedia,
    setSavingMedia,
    mediaSaveError,
    setMediaSaveError,
    mediaSnapshot,
    setMediaSnapshot,
    beginEditMedia,
    cancelEditMedia,
    saveMediaEdit,
  };
}
