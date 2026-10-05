import { createImagesStep } from "./images.ts";

/** Decommission (plan §12): stop recording pre- and post-images once nothing reads them. */
export const imagesOff = createImagesStep("images-off", false);
