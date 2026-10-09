/** DM Sans Light on web, for the local design mix's grey helper lines (owner, 2026-10-07). */
export const DESIGN_MIX_LIGHT_FONT_HREF = "https://fonts.googleapis.com/css2?family=DM+Sans:wght@300&display=swap";

type LinkDocument = Pick<Document, "createElement" | "head" | "querySelector">;

/** Adds the Light stylesheet once. Only the mix calls it, so release pages never load it. */
export function addDesignMixLightFontLink(doc: LinkDocument): void {
  if (doc.querySelector(`link[href="${DESIGN_MIX_LIGHT_FONT_HREF}"]`)) return;
  const link = doc.createElement("link");
  link.rel = "stylesheet";
  link.href = DESIGN_MIX_LIGHT_FONT_HREF;
  doc.head.appendChild(link);
}

type LightFontLoad = {
  /** The page on web; nothing on iPhone and Android. */
  readonly doc?: LinkDocument;
  readonly load: () => Promise<void>;
  readonly warn: (message: string, error: unknown) => void;
};

/** Mix-only start-up step: the web stylesheet plus the registered face. A failed load is reported, never thrown. */
export async function loadDesignMixLightFont({ doc, load, warn }: LightFontLoad): Promise<void> {
  if (doc) addDesignMixLightFontLink(doc);
  try {
    await load();
  } catch (error) {
    warn("[AppProviders] design mix Light font failed to load", error);
  }
}
