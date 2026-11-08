import type { FrameIconName } from "./frameIcons";
import { frameBreadcrumbTrail, type FrameNavSection } from "./frameNav";

/**
 * The command palette's rules (#5796, slice 1): the pages it lists, how typed
 * words narrow them, and the keys that open it. The pages come from the
 * sections the menu draws (`visibleFrameSections`), so the palette offers a
 * role exactly the pages the menu offers it, never one the menu hides.
 */

/** One page the palette can open. */
export type PalettePage = {
  label: string;
  path: string;
  icon: FrameIconName;
  /** Where the menu keeps it: the section, then the group when it has its own name. */
  place: string[];
};

/** Every page in `sections`, in menu order, each with its place in the menu. */
export function palettePages(
  sections: readonly FrameNavSection[],
): PalettePage[] {
  return sections.flatMap((section) =>
    section.groups.flatMap((group) =>
      group.items.map((item) => ({
        label: item.label,
        path: item.path,
        icon: item.icon,
        // The breadcrumb's rule: an untitled group, or one named like its
        // section, adds no crumb of its own.
        place: frameBreadcrumbTrail({ section, group, item }).slice(0, -1),
      })),
    ),
  );
}

function words(text: string): string[] {
  return text.trim().toLowerCase().split(/\s+/).filter(Boolean);
}

/**
 * The pages that hold every typed word, in any case and any order, in their
 * own name or their place in the menu. A page whose name starts with what was
 * typed comes first, then a page whose name holds every word, then a page
 * found by its section or group; menu order within each. Nothing typed lists
 * every page.
 *
 * Page names hold no digits or "@", so an ID, an email, a phone number or an
 * order number matches no page, and Enter on one still goes to Find linked
 * records (commandPaletteModel.test.ts pins this for each kind).
 */
export function matchPalettePages(
  pages: readonly PalettePage[],
  query: string,
): PalettePage[] {
  const typed = words(query);
  if (typed.length === 0) return [...pages];
  const phrase = typed.join(" ");
  const ranked: PalettePage[][] = [[], [], []];
  for (const page of pages) {
    const name = page.label.toLowerCase();
    const where = `${name} ${page.place.join(" ").toLowerCase()}`;
    if (!typed.every((word) => where.includes(word))) continue;
    if (name.startsWith(phrase)) ranked[0].push(page);
    else if (typed.every((word) => name.includes(word))) ranked[1].push(page);
    else ranked[2].push(page);
  }
  return ranked.flat();
}

/** The parts of a key press the shortcut reads. */
export type PaletteKey = Pick<
  KeyboardEvent,
  "key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey"
>;

/**
 * Cmd+K or Ctrl+K, with no Shift or Alt. The key that types "k" opens it
 * wherever a layout puts it (Dvorak). On a layout that types no Latin letter
 * there (Thai), the physical K key opens it, so a Thai admin's Ctrl+K still
 * works.
 */
export function isPaletteShortcut(event: PaletteKey): boolean {
  if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) {
    return false;
  }
  const key = event.key.toLowerCase();
  if (key === "k") return true;
  return event.code === "KeyK" && !/^[a-z]$/.test(key);
}
