import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";
import { Platform } from "react-native";

import {
  updateCachedProfileAvatarForIdentity,
  uploadProfileAvatarForActiveSession,
} from "@mobile/account/profileAvatarUpload";
import { getMobileEnv } from "@mobile/config/env";
import { useToast } from "@mobile/hooks/useToast";
import { useCopy } from "@mobile/i18n/useCopy";
import { compressProfileAvatarWeb } from "@mobile/lib/compressProfileAvatarWeb";

export function useProfileAvatarUpload(initialAvatarUrl?: string | null) {
  const queryClient = useQueryClient();
  const tc = useCopy();
  const toast = useToast();
  const [avatarUrl, setAvatarUrl] = useState<string | null>(
    initialAvatarUrl?.trim() || null,
  );
  const [uploading, setUploading] = useState(false);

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
        toast.show(tc("Could not upload photo. Please try again."));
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

  return {
    avatarUrl,
    pickAndUpload,
    setAvatarUrl,
    uploading,
  };
}
