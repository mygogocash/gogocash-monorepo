import { useRouter } from "expo-router";
import { useCallback, useMemo, useState } from "react";

import { announcePolitely } from "@mobile/a11y/announce";
import { buildProtectedLoginRedirect } from "@mobile/auth/routeGuard";
import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
import { applyDesignMixSoonTags } from "@mobile/design/designMix";
import { guideServiceHref, guideServiceRate, useGuideServiceRates } from "@mobile/design/guide/GuideServiceTile";
import { useCopy } from "@mobile/i18n/useCopy";
import { useSuppressHostedBottomNav } from "@mobile/navigation/bottomNavHost";
import { HOME_SERVICE_SLOTS, isHomePinnableService, type CustomerServiceEntry } from "@mobile/navigation/customerServiceRegistry";
import {
  clearHomeServicePreference,
  saveHomeServicePreference,
  useHomeServicePreference,
} from "@mobile/navigation/homeServicePreference";
import { useCustomerServices } from "@mobile/navigation/useCustomerServices";
import { useOpenCustomerV2Link } from "@mobile/navigation/useOpenCustomerV2Link";
import { useScreenFocused } from "@mobile/navigation/useScreenFocused";
import {
  canPinMoreServices,
  canUnpinService,
  groupCustomerServices,
  keepIneligiblePins,
  movePinnedService,
  pinService,
  serviceGroupTitle,
  serviceLabel,
  unpinService,
  yourServices,
} from "@mobile/screens/v2/services/serviceDirectory";
import { goBackOr } from "@mobile/navigation/goBackOr";

import { ServicesGuide, type ServicesGuideItem } from "./ServicesGuide";
import { moveServiceTo } from "./servicesReorder";

/*
 * useOpenService and useYourServicesEditor are gogocash-v2's own, from
 * screens/v2/services/CustomerServicesV2Screen.tsx. That file is the GoGoCash
 * 2.0 More page (its tiles pull in the 2.0 launch overlay), so only these two
 * hooks come over, here. Two lines of theirs stay out: the GoGoPass funnel tap
 * (`gogopass_entry_tapped`) and `home_services_customized` are events
 * production's analytics schema does not have yet.
 */

/**
 * Same rule as Home's launcher: a protected route goes through sign-in and
 * back. Tab services (Shop, Quest) return to the existing (tabs) navigator.
 * All services in the design mix opens its tiles the same way.
 */
function useOpenService() {
  const openLink = useOpenCustomerV2Link();
  const { ready, isAuthed } = useAuthGuardSession();
  return useCallback(
    (service: CustomerServiceEntry) => {
      if (service.state !== "available") return;
      const href =
        ready && isAuthed
          ? service.href
          : (buildProtectedLoginRedirect(service.href) ?? service.href);
      openLink(href);
    },
    [isAuthed, openLink, ready],
  );
}

/**
 * "Your services" edit mode: every change saves at once (Home updates through
 * the shared preference) and is announced to screen readers. All services in
 * the design mix edits Home with the same rules. A press-and-hold drag drops a
 * row into its new slot (moveTo); a screen reader moves it one slot (move).
 */
function useYourServicesEditor(
  services: readonly CustomerServiceEntry[],
  pinned: readonly CustomerServiceEntry[],
  stored: readonly string[] | null,
  tc: ReturnType<typeof useCopy>,
) {
  const ids = useMemo(() => pinned.map((service) => service.id), [pinned]);
  const commit = useCallback(
    (next: readonly string[] | null, message: string) => {
      if (!next) return;
      // Edits act on what the member sees; saved pins that are not eligible
      // today ride along so they return when they are.
      void saveHomeServicePreference(keepIneligiblePins(next, stored, services));
      announcePolitely(message);
    },
    [services, stored],
  );
  return {
    add: (service: CustomerServiceEntry) =>
      commit(
        pinService(ids, service.id),
        tc("{service} added to your services", { service: serviceLabel(service, tc) }),
      ),
    remove: (service: CustomerServiceEntry) =>
      commit(
        unpinService(ids, service.id),
        tc("{service} removed from your services", { service: serviceLabel(service, tc) }),
      ),
    move: (service: CustomerServiceEntry, direction: "up" | "down") =>
      commit(
        movePinnedService(ids, service.id, direction),
        direction === "up"
          ? tc("{service} moved up", { service: serviceLabel(service, tc) })
          : tc("{service} moved down", { service: serviceLabel(service, tc) }),
      ),
    moveTo: (service: CustomerServiceEntry, to: number) =>
      commit(
        moveServiceTo(ids, service.id, to),
        tc("{service} moved to position {position}", { position: to + 1, service: serviceLabel(service, tc) }),
      ),
    reset: () => {
      void clearHomeServicePreference();
      announcePolitely(tc("Your services are back to the default"));
    },
  };
}

/**
 * /services in the design mix (owner, 2026-10-12): layout A. The services, groups,
 * names and Home pins are the live app's own (useCustomerServices, the saved Home
 * order); GoLink and GoGoTrack read "soon" as on Home.
 */
export function ServicesGuideScreen() {
  const tc = useCopy();
  const router = useRouter();
  useSuppressHostedBottomNav(useScreenFocused());
  const live = useCustomerServices();
  // The favourites tile is named as the page it opens, รายการโปรด (owner, 2026-10-11),
  // here and in what a screen reader hears after an edit.
  const services = useMemo(
    () => applyDesignMixSoonTags(live).map((service) => (service.id === "favorite" ? { ...service, label: "My favorites" } : service)),
    [live],
  );
  const { preference, ready } = useHomeServicePreference();
  const pinnedServices = useMemo(() => yourServices(services, preference), [preference, services]);
  const editor = useYourServicesEditor(services, pinnedServices, preference, tc);
  // As the v2 page: sign-in first where needed, and a tab (Quests) returns to the tabs.
  const openService = useOpenService();
  const rates = useGuideServiceRates();
  const [editing, setEditing] = useState(false);

  const item = (service: CustomerServiceEntry): ServicesGuideItem => ({
    label: serviceLabel(service, tc),
    rate: guideServiceRate(service.id, rates),
    service,
  });
  const pinnedIds = pinnedServices.map((service) => service.id);
  const groups = groupCustomerServices(services).map((group) => ({
    id: group.id,
    items: group.services.map(item),
    title: serviceGroupTitle(group.id, tc),
  }));
  // Edit only once the saved order is read: an edit built on the default list
  // before then would overwrite the member's saved order (as the v2 page).
  const canEdit = ready && pinnedServices.length > 0;

  return (
    <ServicesGuide
      canEdit={canEdit}
      edit={{
        canRemove: canUnpinService(pinnedIds),
        canReset: preference !== null,
        full: !canPinMoreServices(pinnedIds),
        limitNote: tc("You can pin up to {count} services", { count: HOME_SERVICE_SLOTS }),
        onAdd: editor.add,
        onMove: editor.move,
        onMoveTo: editor.moveTo,
        onRemove: editor.remove,
        onReset: editor.reset,
        others: services.filter((service) => isHomePinnableService(service.id) && !pinnedIds.includes(service.id)).map(item),
        pinned: pinnedServices.map(item),
        slots: HOME_SERVICE_SLOTS,
      }}
      editing={canEdit && editing}
      groups={groups}
      onBack={() => goBackOr(router, "/")}
      onOpen={(service) => openService({ ...service, href: guideServiceHref(service) })}
      onToggleEdit={() => setEditing((current) => !current)}
    />
  );
}
