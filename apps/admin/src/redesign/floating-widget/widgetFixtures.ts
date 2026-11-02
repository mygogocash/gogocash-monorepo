import type { FloatingWidgetAdmin } from "@gogocash/contracts";

import type { FloatingWidgetFormItem } from "@/components/floating-widget/floatingWidgetForm";

export const FIXTURE_ADMIN_SET: FloatingWidgetAdmin[] = [
  {
    widgetId: "fw1",
    enabled: true,
    priority: 100,
    label: "Songkran gift",
    imageStaticUrl:
      "https://placehold.co/160x160/e2e8f0/64748b.png?text=Bubble",
    imageAnimatedUrl: null,
    motion: "bob",
    appearance: {
      size: 64,
      shape: "circle",
      corner: "bottom-right",
    },
    link: { kind: "app", destination: "quest" },
    startsAt: "2026-04-01T00:00:00+07:00",
    endsAt: "2026-12-31T23:59:00+07:00",
  },
  {
    widgetId: "fw2",
    enabled: false,
    priority: 50,
    label: "Invite friends",
    imageStaticUrl:
      "https://placehold.co/160x160/e2e8f0/64748b.png?text=Invite",
    imageAnimatedUrl: null,
    motion: "none",
    appearance: {
      size: 48,
      shape: "rounded-square",
      corner: "top-right",
    },
    link: { kind: "app", destination: "referral" },
    startsAt: "2026-01-01T00:00:00+07:00",
    endsAt: "2026-06-01T00:00:00+07:00",
  },
];

export const FIXTURE_DRAFT: FloatingWidgetFormItem = {
  key: "fw1",
  widgetId: "fw1",
  enabled: true,
  priority: "100",
  label: "Songkran gift",
  imageStaticUrl: FIXTURE_ADMIN_SET[0]!.imageStaticUrl,
  imageAnimatedUrl: "",
  motion: "bob",
  appearance: FIXTURE_ADMIN_SET[0]!.appearance,
  linkKind: "app",
  appKey: "quest",
  appId: "",
  externalUrl: "",
  startsAt: "2026-04-01T00:00",
  endsAt: "2026-12-31T23:59",
};
