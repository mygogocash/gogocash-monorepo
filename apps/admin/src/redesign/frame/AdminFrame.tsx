"use client";

import { usePathname, useSearchParams } from "next/navigation";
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
import { usePermissions } from "@/hooks/usePermissions";
import { publishAdminSidebarRight } from "@/lib/adminResponsive";

import { DetailPanelLayer } from "../ui/DetailPanelDock";
import { FrameIcon } from "./frameIcons";
import {
  frameBreadcrumbTrail,
  frameContentShell,
  frameSubPageCrumb,
  resolveFrameLocation,
  visibleFrameSections,
  type FrameNavSection,
  type FrameSectionKey,
} from "./frameNav";
import FrameRail from "./FrameRail";
import FrameSectionMenu from "./FrameSectionMenu";
import FrameTopBar, { FrameBreadcrumb } from "./FrameTopBar";
import { PageCrumbsProvider, PagePlaceProvider } from "./pageCrumbs";

/**
 * The October 2026 admin frame (redesign Page 1, #3508; board `Main.dc.html`,
 * approved 14 Oct 2026, frame-only since 16 Oct; dark board `Ink.dc.html`).
 * Rail, section menu, top bar and a `surface` main panel on the `page` ground,
 * light or dark as the admin chose, like the classic frame (D2, #4348; #4358).
 *
 * Every page renders inside it unchanged; a page opts into the new look on its
 * own (PageHeader and the page's own design-mix piece). A page outside the
 * menu shows the rail only (#4354).
 */
export default function AdminFrame({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { can, apiRole } = usePermissions();
  const sections = useMemo(
    () => visibleFrameSections(can, apiRole),
    [can, apiRole],
  );

  const [menuCollapsed, setMenuCollapsed] = useState(false);
  const [pageCrumbs, setPageCrumbs] = useState<readonly string[]>([]);
  // The menu item the page says it lives under (`useFramePagePlace`).
  const [pagePlace, setPagePlace] = useState<string | null>(null);
  // The drawer (below lg) belongs to the page it was opened on: navigating
  // anywhere closes it without an effect.
  const [drawerOpenedOn, setDrawerOpenedOn] = useState<string | null>(null);
  const drawerOpen = drawerOpenedOn === pathname;
  const closeDrawer = useCallback(() => setDrawerOpenedOn(null), []);
  // Pages outside the menu take only the rail's width (#4354).
  const outsideMenu =
    resolveFrameLocation(sections, pagePlace ?? pathname, "") === null;
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const drawerCloseRef = useRef<HTMLButtonElement>(null);
  // Escape and Close menu hand focus back to Open menu; following a link
  // (closeDrawer) does not, the page changes.
  const dismissDrawer = useCallback(() => {
    setDrawerOpenedOn(null);
    menuButtonRef.current?.focus();
  }, []);
  // The search shows only to an admin the menu offers Find linked records.
  const showSearch = sections.some((section) =>
    section.groups.some((group) =>
      group.items.some((item) => item.path === "/ops-search"),
    ),
  );

  useEffect(() => {
    if (!drawerOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") dismissDrawer();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [drawerOpen, dismissDrawer]);

  useEffect(() => {
    if (drawerOpen) drawerCloseRef.current?.focus();
  }, [drawerOpen]);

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

  const pane = (onNavigate?: () => void, collapsed = false) => (
    <Suspense
      fallback={
        <FrameNavPane
          sections={sections}
          pathname={pathname}
          at={pagePlace}
          search=""
          menuCollapsed={collapsed}
          onToggleMenu={() => setMenuCollapsed((v) => !v)}
          onExpandMenu={() => setMenuCollapsed(false)}
          onNavigate={onNavigate}
        />
      }
    >
      <FrameNavPaneWithSearch
        sections={sections}
        pathname={pathname}
        at={pagePlace}
        menuCollapsed={collapsed}
        onToggleMenu={() => setMenuCollapsed((v) => !v)}
        onExpandMenu={() => setMenuCollapsed(false)}
        onNavigate={onNavigate}
      />
    </Suspense>
  );

  return (
    // The boards set equal-width digits on the whole page, not per number.
    <div className="bg-ggc-page font-ggc text-ggc-body text-ggc-ink flex min-h-dvh tabular-nums">
      {/* The boards share the width 1 to 999 between the menu (304px) and the
          page (560px), so the menu takes a sliver of any spare width, exactly
          as on the canvas. Collapsed, the rail keeps its 64px. */}
      <div
        ref={paneRef}
        className={`sticky top-0 hidden h-dvh lg:flex ${
          menuCollapsed || outsideMenu ? "shrink-0" : "min-w-0 flex-[1_1_304px]"
        }`}
      >
        {pane(undefined, menuCollapsed)}
      </div>

      {drawerOpen ? (
        <div className="fixed inset-0 z-50 lg:hidden">
          <button
            type="button"
            aria-label="Close menu"
            onClick={dismissDrawer}
            className="bg-ggc-scrim/40 absolute inset-0 h-full w-full"
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Admin menu"
            className="bg-ggc-page shadow-ggc-panel relative flex h-full w-fit max-w-[85vw]"
          >
            {pane(closeDrawer)}
            <button
              ref={drawerCloseRef}
              type="button"
              aria-label="Close menu"
              onClick={dismissDrawer}
              className="rounded-ggc-md text-ggc-ink-muted hover:bg-ggc-line absolute top-3 right-3 flex h-9 w-9 items-center justify-center"
            >
              <FrameIcon name="close" size={18} />
            </button>
          </div>
        </div>
      ) : null}

      <main className="rounded-ggc-2xl border-ggc-line bg-ggc-surface m-2 flex min-w-0 flex-[999_1_560px] flex-col overflow-clip border">
        <FrameTopBar
          onOpenMenu={() => setDrawerOpenedOn(pathname)}
          menuButtonRef={menuButtonRef}
          showSearch={showSearch}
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
        {/* The boards' content column, from the panel's left edge, not
            centred: each board's own width and bottom space. A page's side
            panel docks in the layer around it, edge to edge. */}
        <DetailPanelLayer>
          <div className={frameContentShell(pathname)}>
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
    </div>
  );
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
  onNavigate?: () => void;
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
  onNavigate,
}: PaneProps) {
  const location = resolveFrameLocation(
    sections,
    at ?? pathname,
    at ? "" : search,
  );
  // A rail pick shows another section's menu until the admin moves on; it is
  // remembered against the page it was made on, so navigating resets it.
  const [pick, setPick] = useState<{
    key: FrameSectionKey;
    on: string;
  } | null>(null);
  // A page outside the menu (pages 82 and 83) shows the rail only, no section
  // picked, until the admin picks one (#4354).
  const shownKey =
    (pick && pick.on === pathname ? pick.key : null) ??
    location?.section.key ??
    null;
  const shown = sections.find((s) => s.key === shownKey) ?? null;

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1">
      <FrameRail
        sections={sections}
        shownSection={menuCollapsed ? null : shownKey}
        menuCollapsed={menuCollapsed}
        hasMenu={shownKey !== null}
        onPick={(key) => {
          setPick({ key, on: pathname });
          onExpandMenu();
        }}
        onToggleMenu={onToggleMenu}
        onNavigate={onNavigate}
      />
      {shown && !menuCollapsed ? (
        <FrameSectionMenu
          section={shown}
          currentPath={location?.item.path ?? null}
          onNavigate={onNavigate}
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
  pageCrumbs: readonly string[];
};

function FrameBreadcrumbFor({
  sections,
  pathname,
  at,
  search,
  pageCrumbs,
}: BreadcrumbForProps) {
  const trail = frameBreadcrumbTrail(
    resolveFrameLocation(sections, at ?? pathname, at ? "" : search),
  );
  if (trail.length === 0) return <FrameBreadcrumb trail={trail} />;
  const sub = frameSubPageCrumb(pathname, search);
  return (
    <FrameBreadcrumb trail={[...trail, ...(sub ? [sub] : []), ...pageCrumbs]} />
  );
}
