"use client";
import AdminScopeChip from "@/components/admin/AdminScopeChip";
import { ThemeToggleButton } from "@/components/common/ThemeToggleButton";
import { GlobalSearchForm } from "@/components/header/GlobalSearchForm";
import NotificationDropdown from "@/components/header/NotificationDropdown";
import UserDropdown from "@/components/header/UserDropdown";
import AdminBrandMark from "@/components/common/AdminBrandMark";
import { isAdminOverlayNav, useSidebar } from "@/context/SidebarContext";
import { useApi } from "@/hooks/useApi";
import { listMyCashbackUsers } from "@/lib/api/myCashbackUsersApi";
import { universalSearch } from "@/lib/api/universalSearchApi";
import { publishAdminHeaderBottom } from "@/lib/adminResponsive";
import {
  createSearchGenerationGate,
  resolveGlobalSearchHref,
  searchGlobalAdminCatalog,
  type GlobalDashboardSearchResults,
} from "@/lib/globalDashboardSearch";
import Link from "next/link";
import { useRouter } from "next/navigation";
import React, {
  useState,
  useEffect,
  useRef,
  startTransition,
  useCallback,
  type FormEvent,
} from "react";

const SEARCH_DEBOUNCE_MS = 300;
const PREVIEW_LIMIT = 5;

const AppHeader: React.FC = () => {
  const [searchQuery, setSearchQuery] = useState("");
  const [previewOpen, setPreviewOpen] = useState(false);
  const [searchLoading, setSearchLoading] = useState(false);
  const [previewResults, setPreviewResults] =
    useState<GlobalDashboardSearchResults>({
      users: [],
      mycashbackUsers: [],
      offers: [],
      withdraws: [],
      universal: null,
    });
  const searchBoundaryRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLElement>(null);
  const previewOpenRef = useRef(previewOpen);
  const { getUsers, getOffers, getWithdraws } = useApi();
  const apiRef = useRef({
    getUsers,
    getOffers,
    getWithdraws,
    listMyCashbackUsers,
    universalSearch,
  });
  const router = useRouter();

  useEffect(() => {
    apiRef.current = {
      getUsers,
      getOffers,
      getWithdraws,
      listMyCashbackUsers,
      universalSearch,
    };
  }, [getUsers, getOffers, getWithdraws]);

  useEffect(() => {
    previewOpenRef.current = previewOpen;
  }, [previewOpen]);
  const { toggleSidebar } = useSidebar();

  useEffect(() => {
    const el = headerRef.current;
    if (!el) return;
    const publish = () => publishAdminHeaderBottom(el);
    publish();
    const ro = new ResizeObserver(publish);
    ro.observe(el);
    window.addEventListener("resize", publish);
    window.addEventListener("scroll", publish, { passive: true });
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", publish);
      window.removeEventListener("scroll", publish);
      publishAdminHeaderBottom(null);
    };
  }, []);

  const handleDesktopSidebarToggle = () => {
    if (!isAdminOverlayNav(window.innerWidth)) {
      toggleSidebar();
    }
  };

  const inputRef = useRef<HTMLInputElement>(null);
  const inputMobileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key === "k") {
        event.preventDefault();
        if (
          typeof window !== "undefined" &&
          isAdminOverlayNav(window.innerWidth)
        ) {
          inputMobileRef.current?.focus();
        } else {
          inputRef.current?.focus();
        }
      }
    };

    document.addEventListener("keydown", handleKeyDown);

    return () => {
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, []);

  const searchGenerationRef = useRef(createSearchGenerationGate());

  // Debounced search and fetch preview results (use apiRef to avoid effect re-running on every render)
  useEffect(() => {
    const seq = searchGenerationRef.current.begin();
    if (!searchQuery.trim()) {
      startTransition(() => {
        setPreviewResults({
          users: [],
          mycashbackUsers: [],
          offers: [],
          withdraws: [],
          universal: null,
        });
        setPreviewOpen(false);
        setSearchLoading(false);
      });
      return;
    }

    const t = setTimeout(() => {
      const api = apiRef.current;
      setSearchLoading(true);
      setPreviewOpen(true);

      void searchGlobalAdminCatalog(searchQuery, api, { limit: PREVIEW_LIMIT })
        .then((results) => {
          if (searchGenerationRef.current.isCurrent(seq)) {
            setPreviewResults(results);
          }
        })
        .catch(() => {
          if (searchGenerationRef.current.isCurrent(seq)) {
            setPreviewResults({
              users: [],
              mycashbackUsers: [],
              offers: [],
              withdraws: [],
              universal: null,
            });
          }
        })
        .finally(() => {
          if (searchGenerationRef.current.isCurrent(seq)) {
            setSearchLoading(false);
          }
        });
    }, SEARCH_DEBOUNCE_MS);

    return () => {
      clearTimeout(t);
    };
  }, [searchQuery]);

  // Close preview on click outside (use ref to avoid stale closure and only set when open)
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (
        !searchBoundaryRef.current?.contains(e.target as Node) &&
        previewOpenRef.current
      ) {
        setPreviewOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const handleGlobalSearchSubmit = useCallback(
    (e: FormEvent) => {
      e.preventDefault();
      const trimmed = searchQuery.trim();
      if (trimmed) {
        router.push(resolveGlobalSearchHref(trimmed, previewResults));
      }
      setPreviewOpen(false);
    },
    [previewResults, router, searchQuery],
  );

  return (
    <header
      ref={headerRef}
      className="sticky top-0 z-50 flex w-full shrink-0 border-b border-gray-200 bg-white pt-[env(safe-area-inset-top,0px)] shadow-sm dark:border-gray-800 dark:bg-gray-900"
    >
      <div className="flex grow flex-col items-center justify-between lg:flex-row lg:px-6">
        <div
          ref={searchBoundaryRef}
          className="flex w-full flex-col gap-2 px-3 py-3 sm:gap-4 lg:flex-row lg:items-center lg:gap-4 lg:px-0 lg:py-4"
        >
          <div className="flex w-full min-w-0 items-center justify-between gap-2 sm:gap-4 lg:w-auto lg:shrink-0 lg:justify-normal">
            {/* Desktop only: collapse the left rail. Phone/tablet use dock More. */}
            <button
              type="button"
              className="z-[99999] hidden h-11 min-h-[44px] w-11 min-w-[44px] items-center justify-center rounded-lg border border-gray-200 text-gray-500 lg:flex dark:border-gray-800 dark:text-gray-400"
              onClick={handleDesktopSidebarToggle}
              aria-label="Toggle navigation sidebar"
            >
              <svg
                width="16"
                height="12"
                viewBox="0 0 16 12"
                fill="none"
                xmlns="http://www.w3.org/2000/svg"
                aria-hidden
              >
                <path
                  fillRule="evenodd"
                  clipRule="evenodd"
                  d="M0.583252 1C0.583252 0.585788 0.919038 0.25 1.33325 0.25H14.6666C15.0808 0.25 15.4166 0.585786 15.4166 1C15.4166 1.41421 15.0808 1.75 14.6666 1.75L1.33325 1.75C0.919038 1.75 0.583252 1.41422 0.583252 1ZM0.583252 11C0.583252 10.5858 0.919038 10.25 1.33325 10.25L14.6666 10.25C15.0808 10.25 15.4166 10.5858 15.4166 11C15.4166 11.4142 15.0808 11.75 14.6666 11.75L1.33325 11.75C0.919038 11.75 0.583252 11.4142 0.583252 11ZM1.33325 5.25C0.919038 5.25 0.583252 5.58579 0.583252 6C0.583252 6.41421 0.919038 6.75 1.33325 6.75L7.99992 6.75C8.41413 6.75 8.74992 6.41421 8.74992 6C8.74992 5.58579 8.41413 5.25 7.99992 5.25L1.33325 5.25Z"
                  fill="currentColor"
                />
              </svg>
            </button>

            <Link
              href="/dashboard"
              className="min-w-0 lg:hidden"
              aria-label="GoGoCash Admin"
            >
              <AdminBrandMark />
            </Link>

            {/* Phone/tablet: bell + avatar always visible (⋯ expand row removed). */}
            <div className="flex items-center gap-1 sm:gap-2 lg:hidden">
              <NotificationDropdown />
              <UserDropdown compact showThemeInMenu />
            </div>
          </div>

          <div className="w-full min-w-0 lg:hidden">
            <GlobalSearchForm
              variant="mobile"
              inputRef={inputMobileRef}
              searchQuery={searchQuery}
              onSearchQueryChange={setSearchQuery}
              previewOpen={previewOpen}
              onPreviewOpenChange={setPreviewOpen}
              searchLoading={searchLoading}
              previewResults={previewResults}
              onSubmit={handleGlobalSearchSubmit}
            />
          </div>

          <div className="hidden min-w-0 flex-1 lg:block">
            <GlobalSearchForm
              variant="desktop"
              inputRef={inputRef}
              searchQuery={searchQuery}
              onSearchQueryChange={setSearchQuery}
              previewOpen={previewOpen}
              onPreviewOpenChange={setPreviewOpen}
              searchLoading={searchLoading}
              previewResults={previewResults}
              onSubmit={handleGlobalSearchSubmit}
            />
          </div>
        </div>
        <div className="shadow-theme-md hidden w-full items-center justify-between gap-4 px-5 py-4 lg:flex lg:justify-end lg:px-0 lg:shadow-none">
          <div className="2xsm:gap-3 flex items-center gap-2">
            <AdminScopeChip />
            <ThemeToggleButton />
            <NotificationDropdown />
          </div>
          <UserDropdown />
        </div>
      </div>
    </header>
  );
};

export default AppHeader;
