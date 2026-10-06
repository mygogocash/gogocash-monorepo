import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";
import { Platform } from "react-native";

import {
  updateCachedProfileAvatarForIdentity,
  uploadProfileAvatarForActiveSession,
} from "@mobile/account/profileAvatarUpload";
import { ApiError } from "@mobile/api/client";
import { getMobileEnv } from "@mobile/config/env";
import { useToast } from "@mobile/hooks/useToast";
import {
  toastErrorMessages,
  userErrorMessageFromUnknown,
} from "@mobile/i18n/toastMessages";
import { useCopy } from "@mobile/i18n/useCopy";
import { requestLegalAcceptancePrompt } from "@mobile/legal/legalAcceptanceRecheck";
import { compressProfileAvatarWeb } from "@mobile/lib/compressProfileAvatarWeb";

/** The API's "current Terms not accepted" refusal (RFC 6585 Precondition Required). */
const TERMS_REQUIRED_STATUS = 428;

export function useProfileAvatarUpload(initialAvatarUrl?: string | null) {
  const queryClient = useQueryClient();
  const tc = useCopy();
  const toast = useToast();
  const [avatarUrl, setAvatarUrl] = useState<string | null>(
    initialAvatarUrl?.trim() || null,
  );
  const [uploading, setUploading] = useState(false);
  const [termsRequired, setTermsRequired] = useState(false);

  useEffect(() => {
    setAvatarUrl(initialAvatarUrl?.trim() || null);
  }, [initialAvatarUrl]);

  const uploadFromFile = useCallback(
    async (file: File) => {
      if (!file.type.startsWith("image/")) {
        toast.show(tc("Please choose an image file."));
        return;
      }

      setUploading(true);
      try {
        const result = await uploadProfileAvatarForActiveSession({
          apiUrl: getMobileEnv().apiUrl,
          prepareUpload: async () => ({
            file: await compressProfileAvatarWeb(file),
            filename:
              file.name.replace(/\.\w+$/, ".jpg") || "avatar.jpg",
          }),
        });
        updateCachedProfileAvatarForIdentity(
          queryClient,
          result.requestIdentity,
          result.avatarUrl,
        );
        toast.show(tc("Profile photo updated"));
      } catch (error) {
        /*
         * #1440 — `POST /user/profile/avatar` is `@TermsAccess('current_required')`,
         * so a stale-Terms member gets a 428 here. Collapsing that into "please
         * try again" is a trap: this hook only ever renders on /profile and
         * /profile/info, both excluded from the legal gate, so every retry
         * re-fires the identical refusal and no notice can appear on its own.
         * Surface it as its own state and let the card offer the remedy.
         */
        if (error instanceof ApiError && error.status === TERMS_REQUIRED_STATUS) {
          setTermsRequired(true);
          return;
        }
        // #3041 — a maintenance 5xx is retryable in minutes. The generic
        // upload-failure toast blamed an action that never started.
        toast.show(
          tc(
            userErrorMessageFromUnknown(
              error,
              toastErrorMessages.uploadPhotoFailed,
            ),
          ),
        );
      } finally {
        setUploading(false);
      }
    },
    [queryClient, tc, toast],
  );

  const pickAndUpload = useCallback(async () => {
    if (Platform.OS !== "web" || typeof document === "undefined") {
      toast.show(
        tc(
          "Photo upload isn't available in the app yet. You can update your photo on the GoGoCash website.",
        ),
      );
      return;
    }

    await new Promise<void>((resolve) => {
      const input = document.createElement("input");
      input.type = "file";
      input.accept = "image/*";
      input.onchange = () => {
        const file = input.files?.[0];
        void (async () => {
          if (file) {
            await uploadFromFile(file);
          }
          resolve();
        })();
      };
      input.click();
    });
  }, [tc, toast, uploadFromFile]);

  /*
   * Member-tapped only, and fenced for it: this fires from the "Review Terms
   * now" control the card renders while `termsRequired` is true — never from
   * the 428 itself. A subscriber count of 0 means no gate is mounted to answer,
   * so say so instead of leaving a button that visibly does nothing.
   */
  const reviewTerms = useCallback(() => {
    if (requestLegalAcceptancePrompt() === 0) {
      toast.show(
        tc(
          "We could not open the Terms right now. Please try again in a moment.",
        ),
      );
      return;
    }
    setTermsRequired(false);
  }, [tc, toast]);

  return {
    avatarUrl,
    pickAndUpload,
    reviewTerms,
    setAvatarUrl,
    termsRequired,
    uploading,
  };
}
