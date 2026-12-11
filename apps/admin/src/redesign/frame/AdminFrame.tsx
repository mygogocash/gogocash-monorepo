"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import PageTransition from "@/components/PageTransition";
import RoutePermissionGuard from "@/components/auth/RoutePermissionGuard";
import { useMarkFrameDrawn } from "@/components/theme/frameDrawn";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import { usePermissions } from "@/hooks/usePermissions";
import { publishAdminSidebarRight } from "@/lib/adminResponsive";

import { classicSkinScope } from "../classicSkin";
import { DetailPanelLayer } from "../ui/DetailPanelDock";
import MotionRoot, { KitPresence } from "../ui/MotionRoot";
import CommandPalette from "./CommandPalette";
import { isPaletteShortcut } from "./commandPaletteModel";
import FrameDock, { type FrameSheetKey } from "./FrameDock";
import { focusablePage } from "./focusablePage";
import {
  dockSections,
  accountPageTrail,
  frameBreadcrumbCrumbs,
  frameContentShell,
  frameSubPageCrumb,
  resolveFrameLocation,
  visibleFrameSections,
  type FrameNavSection,
  type FrameSectionKey,
} from "./frameNav";
import FrameNavSheet from "./FrameNavSheet";
import FrameRail from "./FrameRail";
import FrameThemeSwitch from "./FrameThemeSwitch";
import FrameSectionMenu from "./FrameSectionMenu";
import FrameTopBar, { FrameBreadcrumb } from "./FrameTopBar";
import {
  PageCrumbsProvider,
  PagePlaceProvider,
  type PageCrumb,
} from "./pageCrumbs";
import { useStickyBarHidesDock } from "../ui/stickyBar";
import { useOnScreenKeyboard } from "./useOnScreenKeyboard";

/**
 * The dock's height (64px) plus the home bar, published below 768px as
 * `--admin-dock-height` for the frame's bottom space, sticky bars, the side
 * panel and toasts fixed to the window's bottom (#5707). It stays while the
 * keyboard hides the dock: dropping it would shrink the page under the caret
 * (review L4). One class, so the window's root can carry it too (review L1).
 */
const DOCK_SPACE =
  "max-md:[--admin-dock-height:calc(4rem+env(safe-area-inset-bottom,0px))]";

/**
 * While a sticky save bar shows, the dock steps aside below 768px and its
 * space is 0, so the bar is the only thing at the screen's foot and covers no
 * field with the dock under it (#5705 P1-6). Create brand's bar shows for the
 * whole flow, so it leaves the dock in place (review r1 L4).
 */
const DOCK_OFF = "max-md:[--admin-dock-height:0px]";

/** The page's `main`, which Skip to content names (#5705 S6). */
const MAIN_ID = "admin-content";

/**
 * Skip to content (#5705 S6): the first Tab stop, out of sight until it has
 * focus, then a pill at the window's top left over the rail, under the
 * mock-mode banner's inset as the page body is (0 on a real API). Its address
 * names `main`, which is also where a browser without scripts jumps.
 */
const SKIP_LINK =
  "sr-only focus:not-sr-only focus:fixed focus:top-[calc(var(--app-top-inset,0px)+0.5rem)] focus:left-2 focus:z-50 focus:inline-flex focus:h-9 focus:items-center focus:px-4 rounded-ggc-md focus:border border-ggc-line bg-ggc-surface text-ggc-body text-ggc-ink shadow-ggc-dialog font-bold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ggc-accent";

/**
 * The October 2026 admin frame (redesign Page 1, #3508; board `Main.dc.html`,
 * approved 14 Oct 2026, frame-only since 16 Oct; dark board `Ink.dc.html`).
 * Rail, section menu, top bar and a `surface` main panel on the `page` ground,
 * light or dark as the admin chose, like the classic frame (D2, #4348; #4358).
 *
 * Every page renders inside it unchanged; a page opts into the new look on its
 * own (PageHeader and the page's own design-mix piece). A page outside the
 * menu shows the rail only (#4354).
 *
 * Phones and tablets (#5707): below 768px a bottom dock (FrameDock) and from
 * 768 to 1023px the rail alone; either opens a section's pages in a sheet
 * (FrameNavSheet). From 1024px the rail and section menu are unchanged.
 *
 * Motion (#5709 M2): the frame is the kit's MotionRoot, so every page in it
 * follows the device's reduced-motion setting through `motion`, and its side
 * panels and dialogs move once motion's lazily loaded features arrive. A
 * section sheet rises, and drops away when it closes.
 */
export default function AdminFrame({ children }: { children: ReactNode }) {
  return (
    <MotionRoot>
      <FrameBody>{children}</FrameBody>
    </MotionRoot>
  );
}

/** The frame itself, inside the kit's motion root. */
function FrameBody({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { can, apiRole } = usePermissions();
  const sections = useMemo(
    () => visibleFrameSections(can, apiRole),
    [can, apiRole],
  );
  const dock = useMemo(() => dockSections(sections), [sections]);
  // The browser bar takes the ggc page colour while the frame is drawn
  // (ThemeColorMeta, #5705).
  useMarkFrameDrawn();

  const [menuCollapsed, setMenuCollapsed] = useState(false);
  const [pageCrumbs, setPageCrumbs] = useState<readonly PageCrumb[]>([]);
  // The menu item the page says it lives under (`useFramePagePlace`).
  const [pagePlace, setPagePlace] = useState<string | null>(null);
  // A sheet belongs to the page it was opened on: navigating anywhere closes
  // it, in the same render, without an effect. It is dropped, not only hidden,
  // so Back and then Forward to that page never opens it again uninvited and
  // pulls focus into it (review round 2 M1). Only the path counts: a page's
  // own query change leaves it open. Each opening is numbered, so one opened
  // while the last still drops away (#5709 M2) is a new sheet that starts
  // fresh, as a Dialog does on each opening, never the leaving one again.
  const [sheet, setSheet] = useState<{
    key: FrameSheetKey;
    on: string;
    opening: number;
  } | null>(null);
  if (sheet && sheet.on !== pathname) setSheet(null);
  const openSheet = sheet?.key ?? null;
  const openings = useRef(0);
  // The sections the open sheet lists. The sheet is drawn only when it lists
  // one, and the frame behind it is inert only then, so a sheet whose
  // sections all left (a role change) never leaves the page dead.
  const sheetSections =
    openSheet === "more"
      ? dock.more
      : sections.filter((section) => section.key === openSheet);
  const sheetOpen = sheetSections.length > 0;
  // The button that opened it. A tap on iOS Safari never focuses a button,
  // so the Dialog cannot find its opener by focus alone.
  const sheetOpenerRef = useRef<HTMLElement | null>(null);
  const showSheet = useCallback(
    (key: FrameSheetKey, opener: HTMLElement) => {
      sheetOpenerRef.current = opener;
      openings.current += 1;
      setSheet({ key, on: pathname, opening: openings.current });
    },
    [pathname],
  );
  const closeSheet = useCallback(() => setSheet(null), []);
  const sheetOpener = useCallback(() => sheetOpenerRef.current, []);
  const mainRef = useRef<HTMLElement>(null);
  const pageFocus = useCallback(() => focusablePage(mainRef.current), []);
  const keyboardOpen = useOnScreenKeyboard();
  // Toasts and lines drawn at the body sit outside the frame, so the window's
  // root carries the dock's space too (review L1).
  const barHidesDock = useStickyBarHidesDock();
  const dockSpace = barHidesDock ? DOCK_OFF : DOCK_SPACE;
  useEffect(() => {
    const root = document.documentElement;
    root.classList.add(dockSpace);
    return () => root.classList.remove(dockSpace);
  }, [dockSpace]);
  // Pages outside the menu take only the rail's width (#4354).
  const outsideMenu =
    resolveFrameLocation(sections, pagePlace ?? pathname, "") === null;
  // The search shows only to an admin the menu offers Find linked records.
  const showSearch = sections.some((section) =>
    section.groups.some((group) =>
      group.items.some((item) => item.path === "/ops-search"),
    ),
  );
  // The command palette (#5796): Cmd+K, Ctrl+K or the top search open it over
  // the page they were pressed on. Like a sheet, it belongs to that page:
  // navigating anywhere drops it in the same render.
  const [palette, setPalette] = useState<{
    query: string;
    on: string;
  } | null>(null);
  if (palette && palette.on !== pathname) setPalette(null);
  const openPalette = useCallback(
    (query: string) => setPalette({ query, on: pathname }),
    [pathname],
  );
  const closePalette = useCallback(() => setPalette(null), []);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isPaletteShortcut(event)) return;
      // The frame keeps Cmd+K from the browser on every redesigned page.
      event.preventDefault();
      // Never over a dialog: the palette itself (one at a time), a page's
      // pop-up or a section sheet keeps the page, and its focus stays put
      // (#5309).
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      openPalette("");
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [openPalette]);
  // The open page's place in the menu, read with or without its query.
  const locate = (search: string) =>
    resolveFrameLocation(
      sections,
      pagePlace ?? pathname,
      pagePlace ? "" : search,
    );

  // Overlays that sit beside the menu read its right edge, as they do beside
  // the old sidebar.
  const paneRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = paneRef.current;
    if (!el) return;
    const publish = () => publishAdminSidebarRight(el);
    publish();
    const observer = new ResizeObserver(publish);
    observer.observe(el);
    window.addEventListener("resize", publish);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", publish);
      publishAdminSidebarRight(null);
    };
  }, []);

  const pane = (
    <Suspense
      fallback={
        <FrameNavPane
          sections={sections}
          pathname={pathname}
          at={pagePlace}
          search=""
          menuCollapsed={menuCollapsed}
          onToggleMenu={() => setMenuCollapsed((v) => !v)}
          onExpandMenu={() => setMenuCollapsed(false)}
        />
      }
    >
      <FrameNavPaneWithSearch
        sections={sections}
        pathname={pathname}
        at={pagePlace}
        menuCollapsed={menuCollapsed}
        onToggleMenu={() => setMenuCollapsed((v) => !v)}
        onExpandMenu={() => setMenuCollapsed(false)}
      />
    </Suspense>
  );

  return (
    // The boards set equal-width digits on the whole page, not per number.
    // Below 768px the frame keeps the dock's space free at its foot, also
    // while the keyboard hides the dock, so the page never changes height
    // under the caret. While a section sheet is open, everything here is
    // inert: the sheet is drawn at the body, outside it, so Tab, a click or a
    // screen reader reaches only the sheet (#5705 S6).
    <div
      inert={sheetOpen}
      className={`bg-ggc-page font-ggc text-ggc-body text-ggc-ink flex min-h-dvh pb-[var(--admin-dock-height,0px)] tabular-nums ${dockSpace}`}
    >
      <a
        href={`#${MAIN_ID}`}
        onClick={(event) => {
          // Focus, not a jump: the address keeps no #fragment, and the next
          // Tab lands on the first control inside the page.
          event.preventDefault();
          pageFocus()?.focus();
        }}
        className={SKIP_LINK}
      >
        Skip to content
      </a>
      {/* The boards share the width 1 to 999 between the menu (304px) and the
          page (560px), so the menu takes a sliver of any spare width, exactly
          as on the canvas. Collapsed, the rail keeps its 64px. */}
      <div
        ref={paneRef}
        className={`sticky top-0 hidden h-dvh lg:flex ${
          menuCollapsed || outsideMenu ? "shrink-0" : "min-w-0 flex-[1_1_304px]"
        }`}
      >
        {pane}
      </div>

      {/* 768 to 1023px: the rail alone; a pick opens the section's sheet. */}
      <nav
        aria-label="Sections"
        data-testid="frame-rail"
        className="sticky top-0 hidden h-dvh min-h-0 shrink-0 overflow-y-auto md:flex lg:hidden"
      >
        <WithSearch>
          {(search) => (
            <FrameRail
              sections={sections}
              shownSection={locate(search)?.section.key ?? null}
              menuCollapsed={false}
              hasMenu={false}
              onPick={showSheet}
              onToggleMenu={() => {}}
              sheet={{ open: openSheet === "more" ? null : openSheet }}
            />
          )}
        </WithSearch>
      </nav>

      <main
        ref={mainRef}
        id={MAIN_ID}
        className="rounded-ggc-2xl border-ggc-line bg-ggc-surface m-2 flex min-w-0 flex-[999_1_560px] flex-col overflow-clip border outline-none"
      >
        <FrameTopBar
          showSearch={showSearch}
          // Below 768px the switch lives in More; a dock with no More puts it
          // in the account menu instead (#5705 S5b review L1).
          phoneThemeSwitch={dock.more.length === 0}
          onOpenPalette={openPalette}
          breadcrumb={
            <Suspense
              fallback={
                <FrameBreadcrumbFor
                  sections={sections}
                  pathname={pathname}
                  at={pagePlace}
                  search=""
                  pageCrumbs={pageCrumbs}
                />
              }
            >
              <FrameBreadcrumbWithSearch
                sections={sections}
                pathname={pathname}
                at={pagePlace}
                pageCrumbs={pageCrumbs}
              />
            </Suspense>
          }
        />
        {/* The boards' content column: the main panel's whole width, with
            each board's own space above and below. The page's PageContainer
            sets its width, wide or reading (#5707). A page's side panel docks
            in the layer around it, edge to edge; from a 1760px window the
            column keeps an open panel's width clear. With the classic-skin
            piece on, classic pages in it take the GoGoCash palette. */}
        <DetailPanelLayer>
          <div {...classicSkinScope()} className={frameContentShell(pathname)}>
            <PagePlaceProvider value={setPagePlace}>
              <PageCrumbsProvider value={setPageCrumbs}>
                <RoutePermissionGuard>
                  <PageTransition>{children}</PageTransition>
                </RoutePermissionGuard>
              </PageCrumbsProvider>
            </PagePlaceProvider>
          </div>
        </DetailPanelLayer>
      </main>

      <WithSearch>
        {(search) => {
          const location = locate(search);
          return (
            <>
              <FrameDock
                primary={dock.primary}
                more={dock.more}
                currentSection={location?.section.key ?? null}
                openSheet={openSheet}
                hidden={keyboardOpen || barHidesDock}
                onOpen={showSheet}
              />
              {/* The sheet drops away as it closes; focus is back on its
                  button at once. */}
              <KitPresence>
                {sheet && sheetOpen ? (
                  <FrameNavSheet
                    key={sheet.opening}
                    title={
                      openSheet === "more" ? "More" : sheetSections[0].label
                    }
                    sections={sheetSections}
                    currentPath={location?.item.path ?? null}
                    onClose={closeSheet}
                    returnFocus={sheetOpener}
                    pageFocus={pageFocus}
                    top={
                      openSheet === "more" ? (
                        <FrameThemeSwitch variant="row" />
                      ) : undefined
                    }
                  />
                ) : null}
              </KitPresence>
            </>
          );
        }}
      </WithSearch>
      {palette ? (
        <CommandPalette
          sections={sections}
          canFindRecords={showSearch}
          initialQuery={palette.query}
          onClose={closePalette}
          returnFocus={pageFocus}
          pageFocus={pageFocus}
        />
      ) : null}
    </div>
  );
}

/**
 * Hands a part the page's query string, read behind a Suspense boundary as
 * the panes below do, so the page itself never waits on it; the fallback
 * reads the path alone.
 */
function WithSearch({ children }: { children: (search: string) => ReactNode }) {
  return (
    <Suspense fallback={children("")}>
      <SearchReader>{children}</SearchReader>
    </Suspense>
  );
}

function SearchReader({
  children,
}: {
  children: (search: string) => ReactNode;
}) {
  return children(useSearchParams().toString());
}

type PaneProps = {
  sections: readonly FrameNavSection[];
  pathname: string;
  /** The page's own menu place, read instead of its address. */
  at: string | null;
  search: string;
  menuCollapsed: boolean;
  onToggleMenu: () => void;
  onExpandMenu: () => void;
};

/**
 * Query-aware parts (`/brands?tab=commission` is its own menu item) read the
 * search string behind a Suspense boundary, as AppSidebar does, so the page
 * itself never waits on it; the fallback matches on the path alone.
 */
function FrameNavPaneWithSearch(props: Omit<PaneProps, "search">) {
  const search = useSearchParams().toString();
  return <FrameNavPane {...props} search={search} />;
}

function FrameNavPane({
  sections,
  pathname,
  at,
  search,
  menuCollapsed,
  onToggleMenu,
  onExpandMenu,
}: PaneProps) {
  const location = resolveFrameLocation(
    sections,
    at ?? pathname,
    at ? "" : search,
  );
  // A rail pick shows another section's menu until the admin moves on; it is
  // remembered against the page it was made on, so navigating resets it, and
  // it is dropped then, so Back and Forward to that page show the page's own
  // section, not the old pick (#5707 review round 2 M1).
  const [pick, setPick] = useState<{
    key: FrameSectionKey;
    on: string;
  } | null>(null);
  if (pick && pick.on !== pathname) setPick(null);
  // A page outside the menu (pages 82 and 83) shows the rail only, no section
  // picked, until the admin picks one (#4354).
  const shownKey = pick?.key ?? location?.section.key ?? null;
  const shown = sections.find((s) => s.key === shownKey) ?? null;
  const router = useRouter();

  /**
   * Shows the section's menu. With section-overview on, it also opens the
   * section's first page the admin can open, its overview where it has one
   * (the founder, 10 Dec 2026: each section opens on its own dashboard), unless
   * that page itself is open. With the piece off, the pick only shows the
   * menu (#5707). The tablet rail and the phone dock keep their sheets.
   */
  const pickSection = (key: FrameSectionKey) => {
    setPick({ key, on: pathname });
    onExpandMenu();
    if (!isAdminDesignMixOn("section-overview")) return;
    const first = sections.find((s) => s.key === key)?.groups[0]?.items[0];
    if (!first) return;
    // The page itself, read from the address: the menu's place for a page is
    // the nearest menu page above it (a brand's own page sits under Brands)
    // or the place it names (a member's page names Members), and neither is
    // the first page being open (CodeRabbit on #8910).
    const here = resolveFrameLocation(sections, pathname, search);
    const open =
      here?.item.path === first.path && first.path.split("?")[0] === pathname;
    if (!open) router.push(first.path);
  };

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1">
      {/* The rail is the frame's "Sections" landmark at this width, as the
          tablet rail and the phone dock are at theirs (#5705 S6); the section
          menu beside it is its own "<section> pages" landmark. On a window too
          short for every rail button, the rail's section list scrolls and its
          foot (Settings, the switch, Collapse) stays in view; the landmark
          itself scrolls only on a window too short even for the foot (#5705
          S5b review M3 and round 2 M1). */}
      <nav
        aria-label="Sections"
        data-testid="frame-pane-rail"
        className="flex min-h-0 shrink-0 overflow-y-auto"
      >
        <FrameRail
          sections={sections}
          shownSection={menuCollapsed ? null : shownKey}
          menuCollapsed={menuCollapsed}
          hasMenu={shownKey !== null}
          onPick={pickSection}
          onToggleMenu={onToggleMenu}
        />
      </nav>
      {shown && !menuCollapsed ? (
        <FrameSectionMenu
          section={shown}
          currentPath={location?.item.path ?? null}
        />
      ) : null}
    </div>
  );
}

function FrameBreadcrumbWithSearch(props: Omit<BreadcrumbForProps, "search">) {
  const search = useSearchParams().toString();
  return <FrameBreadcrumbFor {...props} search={search} />;
}

type BreadcrumbForProps = {
  sections: readonly FrameNavSection[];
  pathname: string;
  /** The page's own menu place, read instead of its address. */
  at: string | null;
  search: string;
  /** What the page adds after the trail (`useFramePageCrumbs`). */
  pageCrumbs: readonly PageCrumb[];
};

function FrameBreadcrumbFor({
  sections,
  pathname,
  at,
  search,
  pageCrumbs,
}: BreadcrumbForProps) {
  const location = resolveFrameLocation(
    sections,
    at ?? pathname,
    at ? "" : search,
  );
  // Account settings and Profile sit outside the menu but are not nowhere.
  if (!location) {
    return <FrameBreadcrumb trail={accountPageTrail(pathname) ?? []} />;
  }
  // `sections` is the admin's own menu, so each crumb opens a page they can.
  const trail = frameBreadcrumbCrumbs(location);
  const sub = frameSubPageCrumb(pathname, search);
  const after = [...(sub ? [sub] : []), ...pageCrumbs];
  // The menu's last crumb is the page you are on only at its own address. On
  // a page found under it (`/quest/q1/edit` under Quest list), or placed under
  // it before the page names itself (a member page while its record loads),
  // it stays a link back (review r2 on #8894, L1).
  const own = !at && location.item.path.split("?")[0] === pathname;
  const menu =
    after.length > 0 || own
      ? trail
      : trail.map((crumb, index) =>
          index === trail.length - 1 ? { ...crumb, current: false } : crumb,
        );
  return <FrameBreadcrumb trail={[...menu, ...after]} />;
}
