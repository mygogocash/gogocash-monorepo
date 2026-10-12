import { useRouter } from "expo-router";
import { useMemo, useState } from "react";

import { applyDesignMixSoonTags } from "@mobile/design/designMix";
import { guideServiceHref, guideServiceRate, useGuideServiceRates } from "@mobile/design/guide/GuideServiceTile";
import { useCopy } from "@mobile/i18n/useCopy";
import { useSuppressHostedBottomNav } from "@mobile/navigation/bottomNavHost";
import { HOME_SERVICE_SLOTS, isHomePinnableService, type CustomerServiceEntry } from "@mobile/navigation/customerServiceRegistry";
import { useHomeServicePreference } from "@mobile/navigation/homeServicePreference";
import { useCustomerServices } from "@mobile/navigation/useCustomerServices";
import { useScreenFocused } from "@mobile/navigation/useScreenFocused";
import { useOpenService, useYourServicesEditor } from "@mobile/screens/v2/services/CustomerServicesV2Screen";
import {
  canPinMoreServices,
  canUnpinService,
  groupCustomerServices,
  serviceGroupTitle,
  serviceLabel,
  yourServices,
} from "@mobile/screens/v2/services/serviceDirectory";

import { ServicesGuide, type ServicesGuideItem } from "./ServicesGuide";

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
        onRemove: editor.remove,
        onReset: editor.reset,
        others: services.filter((service) => isHomePinnableService(service.id) && !pinnedIds.includes(service.id)).map(item),
        pinned: pinnedServices.map(item),
        slots: HOME_SERVICE_SLOTS,
      }}
      editing={canEdit && editing}
      groups={groups}
      onBack={() => (router.canGoBack() ? router.back() : router.navigate("/"))}
      onOpen={(service) => openService({ ...service, href: guideServiceHref(service) })}
      onToggleEdit={() => setEditing((current) => !current)}
    />
  );
}
