import { createImagesStep } from "./images.ts";

/** Before D4 (plan §7): every regular collection records pre- and post-images for the bridge's change stream. */
export const imagesOn = createImagesStep("images-on", true);
