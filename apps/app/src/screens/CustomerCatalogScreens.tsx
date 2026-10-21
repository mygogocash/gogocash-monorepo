import { useCallback, useEffect, useRef, useState } from "react";
import { Image, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { router, useLocalSearchParams } from "expo-router";

import {
  addCommerceCartItem,
  createCommerceCheckoutSession,
  getCatalogHome,
  getCatalogProduct,
  getCommerceCart,
  getCommerceOrders,
} from "@mobile/catalog/api";
import type { CustomerCart, CustomerCatalogHome, CustomerCatalogProduct, CustomerOrder } from "@mobile/catalog/types";
import { toastErrorMessages, userErrorMessageFromUnknown } from "@mobile/i18n/toastMessages";
import { useCopy } from "@mobile/i18n/useCopy";
import { useToast } from "@mobile/hooks/useToast";
import { openTrackedDestination } from "@mobile/lib/openTrackedDestination";
import { captureHandledException } from "@mobile/observability/client";
import {
  classifyClientError,
  isExpectedClientException,
} from "@mobile/observability/exceptionIdentity";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { Text } from "@mobile/theme/AppText";
import { sectionHeaderStyle } from "@mobile/theme/sectionHeader";
import { radii } from "@mobile/theme/tokens";
import { getSharedSessionStore } from "@mobile/auth/sharedSessionStore";
import {
  mobileSessionMatchesIdentity,
  resolveMobileSessionIdentity,
  type MobileSessionIdentity,
} from "@mobile/auth/session";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";

function formatMoney(amount: number, currency: string) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(amount / 100);
}

// prod-readiness F19: the checkout URL comes from the server (Stripe returns
// https://checkout.stripe.com/...). Only open a validated HTTPS URL so a
// malformed value or non-web scheme can't be launched, and so a bad value is
// rejected cleanly instead of throwing an unhandled rejection from openURL.
export function toHttpCheckoutUrl(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "https:" || url.username || url.password) return null;
    return url.toString();
  } catch {
    return null;
  }
}

function useAsyncData<T>(load: () => Promise<T>, fallback: T, loaderId: string) {
  const [data, setData] = useState<T>(fallback);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await load());
    } catch (err) {
      // Every loader in this file shared one `surface`, and prod web has no
      // public source maps (#1373), so home/product/cart/orders failures all
      // landed in a single unresolvable issue alongside unrelated causes.
      // Naming the loader and the failure class splits them into issues a
      // human can actually close.
      //
      // Offline / expired-session polls are expected on automatic refresh —
      // keep them on `api_request_failed`, not Error Tracking (#1783).
      if (!isExpectedClientException(err)) {
        captureHandledException(err, {
          surface: "CustomerCatalogScreens",
          $exception_fingerprint: `catalog_load_failed:${loaderId}:${classifyClientError(err)}`,
        });
      }
      setError(userErrorMessageFromUnknown(err, toastErrorMessages.loadCatalogFailed));
    } finally {
      setLoading(false);
    }
  }, [load]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  return { data, error, loading, refresh };
}

function useRenderedSessionOwner(): {
  assertActive: () => Promise<MobileSessionIdentity>;
  isActive: boolean;
  ownerIdentity: MobileSessionIdentity | null;
} {
  const sessionSnapshot = useMobileSessionSnapshot();
  const snapshotIdentity = resolveMobileSessionIdentity(sessionSnapshot);
  const ownerRef = useRef(snapshotIdentity);
  if (!ownerRef.current && snapshotIdentity) {
    ownerRef.current = snapshotIdentity;
  }
  const ownerIdentity = ownerRef.current;
  const isActive = Boolean(
    ownerIdentity && mobileSessionMatchesIdentity(sessionSnapshot, ownerIdentity),
  );
  const assertActive = useCallback(async () => {
    const sessionStore = await getSharedSessionStore();
    if (
      !sessionStore ||
      !ownerIdentity ||
      !mobileSessionMatchesIdentity(
        await sessionStore.getSession(),
        ownerIdentity,
      )
    ) {
      throw new Error("The signed-in account changed.");
    }
    return ownerIdentity;
  }, [ownerIdentity]);

  return { assertActive, isActive, ownerIdentity };
}

export function CustomerCatalogHomeScreen() {
  const { colors } = useTheme();
  const { data, error, loading } = useAsyncData<CustomerCatalogHome>(
    getCatalogHome,
    {
      banners: [],
      shops: [],
      products: [],
    },
    "home",
  );

  return (
    <ScrollView contentContainerStyle={[styles.page, { backgroundColor: colors.background }]}>
      <View style={styles.header}>
        <Text style={[styles.title, { color: colors.ink }]}>Shop GoGoCash</Text>
        <Pressable onPress={() => router.push("/catalog/cart")} style={[styles.headerButton, { borderColor: colors.border }]}>
          <Text style={[styles.headerButtonText, { color: colors.ink }]}>Cart</Text>
        </Pressable>
      </View>
      {loading ? <StateText label="Loading catalog..." /> : null}
      {error ? <StateText label={error} /> : null}
      {data.banners[0] ? (
        <Pressable style={[styles.hero, { backgroundColor: colors.card }]} onPress={() => followBanner(data.banners[0].cta_type, data.banners[0].cta_value)}>
          {data.banners[0].image_url ? (
            <Image source={{ uri: data.banners[0].image_url }} style={styles.heroImage} />
          ) : (
            <View testID="catalog-hero-image-placeholder" style={[styles.heroImage, { backgroundColor: colors.border }]} />
          )}
          <View style={styles.heroText}>
            <Text style={[styles.heroTitle, { color: colors.ink }]}>{data.banners[0].title}</Text>
            {data.banners[0].subtitle ? <Text style={[styles.bodyText, { color: colors.muted }]}>{data.banners[0].subtitle}</Text> : null}
          </View>
        </Pressable>
      ) : null}
      <SectionTitle title="Shops" />
      <View style={styles.horizontalList}>
        {data.shops.map((shop) => (
          <View key={shop._id} style={[styles.shopTile, { backgroundColor: colors.card, borderColor: colors.border }]}>
            {shop.logo_circle || shop.logo ? <Image source={{ uri: shop.logo_circle || shop.logo }} style={styles.shopLogo} /> : null}
            <Text numberOfLines={2} style={[styles.tileTitle, { color: colors.ink }]}>{shop.brand_name}</Text>
          </View>
        ))}
      </View>
      {!loading && !data.shops.length ? <StateText label="No shops available yet." /> : null}
      <SectionTitle title="Products" />
      <View style={styles.productGrid}>
        {data.products.map((product) => (
          <ProductCard key={product._id} product={product} />
        ))}
      </View>
      {!loading && !data.products.length ? <StateText label="No published products yet." /> : null}
    </ScrollView>
  );
}

export function CustomerProductDetailScreen() {
  const { slug } = useLocalSearchParams<{ slug: string }>();
  const { colors } = useTheme();
  const tc = useCopy();
  const { data: product, error, loading } = useAsyncData<CustomerCatalogProduct | null>(
    () => getCatalogProduct(String(slug)),
    null,
    "product",
  );
  const [adding, setAdding] = useState(false);
  const { assertActive, isActive } = useRenderedSessionOwner();

  async function addToCart() {
    if (!product) return;
    setAdding(true);
    try {
      const requestIdentity = await assertActive();
      await addCommerceCartItem(
        product._id,
        product.default_sku,
        1,
        requestIdentity,
      );
      router.push("/catalog/cart");
    } finally {
      setAdding(false);
    }
  }

  if (loading) return <StatePage label="Loading product..." />;
  if (error || !product)
    return (
      <StatePage
        label={tc(error || "We couldn't find this product. It may no longer be available.")}
      />
    );

  return (
    <ScrollView contentContainerStyle={[styles.page, { backgroundColor: colors.background }]}>
      {product.images?.[0] ? <Image source={{ uri: product.images[0] }} style={styles.detailImage} /> : null}
      <Text style={[styles.title, { color: colors.ink }]}>{product.title}</Text>
      <Text style={[styles.price, { color: colors.ink }]}>{formatMoney(product.price_amount, product.currency)}</Text>
      {product.description ? <Text style={[styles.bodyText, { color: colors.muted }]}>{product.description}</Text> : null}
      <Pressable disabled={adding || !isActive} onPress={addToCart} style={[styles.primaryButton, adding || !isActive ? styles.disabledButton : null]}>
        <Text style={styles.primaryButtonText}>{adding ? "Adding..." : "Add to cart"}</Text>
      </Pressable>
    </ScrollView>
  );
}

export function CustomerCartScreen() {
  const { colors } = useTheme();
  const { assertActive, isActive, ownerIdentity } = useRenderedSessionOwner();
  const loadCart = useCallback(() => {
    if (!ownerIdentity) {
      return Promise.reject(new Error("No authenticated session is available."));
    }
    return getCommerceCart(ownerIdentity);
  }, [ownerIdentity]);
  const { data: cart, error, loading, refresh } = useAsyncData<CustomerCart | null>(loadCart, null, "cart");
  const [checkingOut, setCheckingOut] = useState(false);
  const { show: showToast } = useToast();
  // #1517 — a checkout session survives a failed open so the retry reuses it
  // instead of orphaning one server-side per attempt.
  const pendingCheckoutTargetRef = useRef<string | null>(null);

  /**
   * #1517 — this used to end in `Linking.openURL(target)`, two awaits after the
   * tap. On web that is a `window.open` outside the user gesture, so a popup
   * blocker stops it — and it stopped it SILENTLY. Confirmed in
   * react-native-web's `Linking`: its `open()` calls `window.open(...)` and
   * discards the result, and `window.open` returns null when blocked rather
   * than throwing, so `openURL` reaches `Promise.resolve()` and the catch below
   * never ran. (RNW's own docblock claims the promise rejects when the URL does
   * not open. It does not, for this case.) The member paid nothing, saw no
   * error, and `finally` cleared the spinner — indistinguishable from a no-op
   * tap, and invisible in Sentry too.
   *
   * `openTrackedDestination` navigates the CURRENT tab on web (`location.assign`)
   * so there is no popup to block, and returns a typed outcome instead of
   * throwing — which is the part that matters, since the old shape's whole
   * defect was a catch that could not fire.
   */
  async function checkout() {
    setCheckingOut(true);
    try {
      const requestIdentity = await assertActive();
      // #1517 — reuse the session a previous blocked open already created
      // rather than minting a second one. A checkout session is created
      // server-side BEFORE the open, so every failed open used to strand one
      // with no corresponding payment; retrying re-opens the same target.
      let target = pendingCheckoutTargetRef.current;
      if (!target) {
        const session = await createCommerceCheckoutSession(requestIdentity);
        target = toHttpCheckoutUrl(session.checkout_url);
        pendingCheckoutTargetRef.current = target;
      }
      if (!target) {
        pendingCheckoutTargetRef.current = null;
        showToast(toastErrorMessages.checkoutOpenFailed, { durationMs: 6000 });
        captureHandledException(
          new Error("Commerce checkout URL failed validation"),
          { scope: "commerce.checkout.open" },
        );
        return;
      }
      await assertActive();
      const outcome = await openTrackedDestination(target);
      if (!outcome.ok) {
        // Keep the target: the member can retry into the same session.
        showToast(toastErrorMessages.checkoutOpenFailed, { durationMs: 6000 });
        captureHandledException(
          new Error(`Commerce checkout open failed: ${outcome.reason}`),
          { scope: "commerce.checkout.open" },
        );
        return;
      }
      pendingCheckoutTargetRef.current = null;
    } catch (err) {
      // Still reachable: assertActive and createCommerceCheckoutSession throw.
      // The open itself no longer can — that is the point of the typed outcome.
      pendingCheckoutTargetRef.current = null;
      showToast(toastErrorMessages.checkoutOpenFailed, { durationMs: 6000 });
      captureHandledException(err, { scope: "commerce.checkout.open" });
    } finally {
      setCheckingOut(false);
      refresh();
    }
  }

  return (
    <ScrollView contentContainerStyle={[styles.page, { backgroundColor: colors.background }]}>
      <Text style={[styles.title, { color: colors.ink }]}>Cart</Text>
      {loading ? <StateText label="Loading cart..." /> : null}
      {error ? <StateText label={error} /> : null}
      {cart?.items.map((item) => (
        <View key={`${item.product_id}-${item.variant_sku}`} style={[styles.rowCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <Text style={[styles.tileTitle, { color: colors.ink }]}>{item.title}</Text>
          <Text style={[styles.bodyText, { color: colors.muted }]}>Qty {item.quantity} · {formatMoney(item.unit_amount, item.currency)}</Text>
        </View>
      ))}
      {!cart?.items.length && !loading ? <StateText label="Your cart is empty." /> : null}
      {cart?.items.length ? (
        <Pressable disabled={checkingOut || !isActive} onPress={checkout} style={[styles.primaryButton, checkingOut || !isActive ? styles.disabledButton : null]}>
          <Text style={styles.primaryButtonText}>{checkingOut ? "Opening checkout..." : `Checkout ${formatMoney(cart.subtotal_amount, cart.currency)}`}</Text>
        </Pressable>
      ) : null}
    </ScrollView>
  );
}

export function CustomerOrdersScreen() {
  const { colors } = useTheme();
  const { ownerIdentity } = useRenderedSessionOwner();
  const loadOrders = useCallback(() => {
    if (!ownerIdentity) {
      return Promise.reject(new Error("No authenticated session is available."));
    }
    return getCommerceOrders(ownerIdentity);
  }, [ownerIdentity]);
  const { data: orders, loading, error } = useAsyncData<CustomerOrder[]>(loadOrders, [], "orders");
  return (
    <ScrollView contentContainerStyle={[styles.page, { backgroundColor: colors.background }]}>
      <Text style={[styles.title, { color: colors.ink }]}>Orders</Text>
      {loading ? <StateText label="Loading orders..." /> : null}
      {error ? <StateText label={error} /> : null}
      {orders.map((order) => (
        <View key={order._id} style={[styles.rowCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <Text style={[styles.tileTitle, { color: colors.ink }]}>{order.order_number}</Text>
          <Text style={[styles.bodyText, { color: colors.muted }]}>{order.status.replaceAll("_", " ")} · {formatMoney(order.total_amount, order.currency)}</Text>
        </View>
      ))}
      {!orders.length && !loading ? <StateText label="No orders yet." /> : null}
    </ScrollView>
  );
}

export function CustomerCheckoutResultScreen({ status }: { status: "success" | "cancel" }) {
  return (
    <StatePage
      label={status === "success" ? "Payment received. Your order will update shortly." : "Checkout was cancelled."}
      actionLabel={status === "success" ? "View orders" : "Back to cart"}
      onAction={() => router.replace(status === "success" ? "/catalog/orders" : "/catalog/cart")}
    />
  );
}

function ProductCard({ product }: { product: CustomerCatalogProduct }) {
  const { colors } = useTheme();
  return (
    <Pressable onPress={() => router.push(`/catalog/product/${product.slug}`)} style={[styles.productCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
      {product.images?.[0] ? <Image source={{ uri: product.images[0] }} style={styles.productImage} /> : <View style={[styles.productImage, { backgroundColor: colors.border }]} />}
      <Text numberOfLines={2} style={[styles.tileTitle, { color: colors.ink }]}>{product.title}</Text>
      <Text style={[styles.bodyText, { color: colors.muted }]}>{formatMoney(product.price_amount, product.currency)}</Text>
    </Pressable>
  );
}

function SectionTitle({ title }: { title: string }) {
  const { colors } = useTheme();
  // This screen's stylesheet is static — built once at module scope, with no theme to read —
  // so the lock is applied here, where `colors` exists. The inline `color` this used to carry
  // is gone deliberately: it would have overridden the locked one.
  return <Text style={sectionHeaderStyle(colors)}>{title}</Text>;
}

function StateText({ label }: { label: string }) {
  const { colors } = useTheme();
  return <Text style={[styles.bodyText, { color: colors.muted }]}>{label}</Text>;
}

function StatePage({ label, actionLabel, onAction }: { label: string; actionLabel?: string; onAction?: () => void }) {
  const { colors } = useTheme();
  return (
    <View style={[styles.centerPage, { backgroundColor: colors.background }]}>
      <Text style={[styles.title, { color: colors.ink, textAlign: "center" }]}>{label}</Text>
      {actionLabel && onAction ? (
        <Pressable onPress={onAction} style={styles.primaryButton}>
          <Text style={styles.primaryButtonText}>{actionLabel}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

function followBanner(type?: string, value?: string) {
  if (!value || type === "none") return;
  if (type === "product") router.push(`/catalog/product/${value}`);
  // #1517 — swept in with the checkout for the same reason: a bare
  // `Linking.openURL` here was a silently-blockable `window.open` on web. This
  // is a plain function, not a component, so there is no toast to reach for —
  // but the failure at least stops being invisible.
  else if (type === "url") {
    void openTrackedDestination(value).then((outcome) => {
      if (!outcome.ok) {
        captureHandledException(
          new Error(`Catalog banner open failed: ${outcome.reason}`),
          {
            scope: "commerce.banner.open",
            // `reason` is a bounded enum, so this stays low-cardinality while
            // separating "the browser blocked the popup" from "the URL was
            // rejected" — today both group on the same minified frame.
            $exception_fingerprint: `catalog_banner_open_failed:${outcome.reason}`,
          },
        );
      }
    });
  }
}

const styles = StyleSheet.create({
  page: {
    gap: 20,
    padding: 20,
    paddingBottom: 48,
  },
  centerPage: {
    alignItems: "center",
    flex: 1,
    gap: 18,
    justifyContent: "center",
    padding: 24,
  },
  header: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
  },
  title: {
    fontSize: 28,
    fontWeight: "800",
  },
  bodyText: {
    fontSize: 15,
    lineHeight: 20,
  },
  price: {
    fontSize: 22,
    fontWeight: "800",
  },
  headerButton: {
    borderRadius: radii.chip,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 9,
  },
  headerButtonText: {
    fontSize: 15,
    fontWeight: "700",
  },
  hero: {
    borderRadius: 18,
    overflow: "hidden",
  },
  heroImage: {
    aspectRatio: 16 / 9,
    width: "100%",
  },
  heroText: {
    gap: 6,
    padding: 16,
  },
  heroTitle: {
    fontSize: 22,
    fontWeight: "800",
  },
  horizontalList: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 12,
  },
  shopTile: {
    alignItems: "center",
    borderRadius: 14,
    borderWidth: 1,
    gap: 8,
    padding: 14,
    width: 132,
  },
  shopLogo: {
    borderRadius: 24,
    height: 48,
    width: 48,
  },
  productGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 14,
  },
  productCard: {
    borderRadius: 14,
    borderWidth: 1,
    gap: 10,
    padding: 12,
    width: 164,
  },
  productImage: {
    aspectRatio: 1,
    borderRadius: 10,
    width: "100%",
  },
  detailImage: {
    aspectRatio: 1.15,
    borderRadius: 18,
    width: "100%",
  },
  tileTitle: {
    fontSize: 17,
    fontWeight: "800",
  },
  rowCard: {
    borderRadius: 14,
    borderWidth: 1,
    gap: 6,
    padding: 14,
  },
  primaryButton: {
    alignItems: "center",
    backgroundColor: "#0064D6",
    borderRadius: radii.chip,
    minHeight: 48,
    justifyContent: "center",
    paddingHorizontal: 18,
    paddingVertical: 13,
  },
  disabledButton: {
    opacity: 0.6,
  },
  primaryButtonText: {
    color: "#FFFFFF",
    fontSize: 17,
    fontWeight: "800",
  },
});
