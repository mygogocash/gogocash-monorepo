"use client";

import { ADMIN_TABLE_SCROLL_CLASS } from "@/lib/adminResponsive";
import { AdminListCard } from "@/components/common/AdminListCard";
import { useAdminCardList } from "@/hooks/useAdminCardList";
import Link from "next/link";
import { useMemo, useState } from "react";
import type { ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { catalogApi } from "@/lib/api/catalogApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { usePermissions } from "@/hooks/usePermissions";
import type {
  CatalogBanner,
  CatalogProduct,
  CatalogShop,
  CommerceOrder,
} from "@/types/catalog";

type CatalogSection =
  "overview" | "banners" | "shops" | "products" | "inventory" | "orders";

type Props = {
  section: CatalogSection;
};

const navItems: Array<{
  href: string;
  label: string;
  section: CatalogSection;
}> = [
  { href: "/catalog", label: "Overview", section: "overview" },
  { href: "/catalog/banners", label: "Banners", section: "banners" },
  { href: "/catalog/shops", label: "Shops", section: "shops" },
  { href: "/catalog/products", label: "Products", section: "products" },
  { href: "/catalog/inventory", label: "Inventory", section: "inventory" },
  { href: "/catalog/orders", label: "Orders", section: "orders" },
];

const statusClass = {
  draft: "bg-gray-100 text-gray-700 dark:bg-white/[0.02] dark:text-gray-200",
  published:
    "bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-300",
  archived: "bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300",
  pending_payment:
    "bg-yellow-100 text-yellow-800 dark:bg-yellow-900/30 dark:text-yellow-300",
  paid: "bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300",
  processing:
    "bg-indigo-100 text-indigo-700 dark:bg-indigo-900/30 dark:text-indigo-300",
  fulfilled:
    "bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-300",
  cancelled:
    "bg-gray-100 text-gray-700 dark:bg-white/[0.02] dark:text-gray-200",
  refunded:
    "bg-purple-100 text-purple-700 dark:bg-purple-900/30 dark:text-purple-300",
};

function money(amount: number, currency: string) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(
    amount / 100,
  );
}

function StatusPill({ status }: { status: keyof typeof statusClass }) {
  return (
    <span
      className={`inline-flex rounded-full px-2.5 py-1 text-xs font-medium ${statusClass[status]}`}
    >
      {status.replaceAll("_", " ")}
    </span>
  );
}

function EmptyState({ label }: { label: string }) {
  return (
    <div className="rounded-lg border border-dashed border-gray-300 bg-gray-50 px-4 py-10 text-center text-sm text-gray-500 dark:border-gray-600 dark:bg-white/[0.02] dark:text-gray-400">
      No {label} yet.
    </div>
  );
}

export default function CatalogManagementClient({ section }: Props) {
  const queryClient = useQueryClient();
  const { can, canMutateGlobal } = usePermissions();
  const mayMutateGlobal = canMutateGlobal ?? true;
  const canManageCatalog = can("catalog:manage");
  const canWriteBanners = canManageCatalog && mayMutateGlobal;
  const canManageOrders = can("orders:manage");
  const canRefund = can("payments:refund");
  const [draftBannerTitle, setDraftBannerTitle] = useState("");
  const [draftProductTitle, setDraftProductTitle] = useState("");
  const [draftShopBrandId, setDraftShopBrandId] = useState("");
  const [draftShopSlug, setDraftShopSlug] = useState("");

  // Only fetch what this section renders. Every sub-page used to load all four
  // datasets, so opening Orders also pulled banners, shops and products that
  // nothing on the page displays. `shops` is needed by Products too — the
  // "Add product" control is disabled until at least one shop exists.
  const needsBanners = section === "overview" || section === "banners";
  const needsShops =
    section === "overview" || section === "shops" || section === "products";
  const needsProducts =
    section === "overview" || section === "products" || section === "inventory";
  const needsOrders = section === "overview" || section === "orders";

  const bannersQuery = useQuery({
    queryKey: ["catalog", "banners"],
    queryFn: catalogApi.banners,
    enabled: needsBanners,
  });
  const shopsQuery = useQuery({
    queryKey: ["catalog", "shops"],
    queryFn: catalogApi.shops,
    enabled: needsShops,
  });
  const productsQuery = useQuery({
    queryKey: ["catalog", "products"],
    queryFn: catalogApi.products,
    enabled: needsProducts,
  });
  const ordersQuery = useQuery({
    queryKey: ["catalog", "orders"],
    queryFn: catalogApi.orders,
    enabled: needsOrders,
  });

  // An outage must not read as an empty catalog. Without this, all four
  // failures collapse into `?? []` and the operator sees "No banners yet."
  const loadError = [bannersQuery, shopsQuery, productsQuery, ordersQuery].find(
    (query) => query.isError,
  )?.error;

  const banners = bannersQuery.data ?? [];
  const shops = shopsQuery.data ?? [];
  const products = productsQuery.data ?? [];
  const orders = useMemo(() => ordersQuery.data ?? [], [ordersQuery.data]);

  const createBanner = useMutation({
    mutationFn: () =>
      catalogApi.createBanner({
        title: draftBannerTitle,
        image_url: "https://gogocash.co/catalog/banner-placeholder.webp",
        placement: "home_hero",
        status: "draft",
      }),
    onSuccess: () => {
      setDraftBannerTitle("");
      queryClient.invalidateQueries({ queryKey: ["catalog", "banners"] });
    },
  });

  const createProduct = useMutation({
    mutationFn: () => {
      const firstShop = shops[0];
      if (!firstShop?._id)
        throw new Error("Create a shop profile before adding products.");
      return catalogApi.createProduct({
        title: draftProductTitle,
        slug: draftProductTitle
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-+|-+$/g, ""),
        brand_id: firstShop._id,
        shop_slug: firstShop.shop_slug,
        default_sku: "default",
        price_amount: 10000,
        currency: "THB",
        inventory_quantity: 10,
        status: "draft",
      });
    },
    onSuccess: () => {
      setDraftProductTitle("");
      queryClient.invalidateQueries({ queryKey: ["catalog", "products"] });
    },
  });

  // Create shop = select an existing brand + updateShop (a shop is a Brand with
  // shop_* fields; there is no dedicated create-shop endpoint). See issue #504.
  const createShop = useMutation({
    mutationFn: () => {
      if (!draftShopBrandId)
        throw new Error("Select a brand to create a shop.");
      const slug = draftShopSlug
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");
      return catalogApi.updateShop(draftShopBrandId, {
        shop_slug: slug,
        shop_status: "published",
        shop_visible: true,
      });
    },
    onSuccess: () => {
      setDraftShopBrandId("");
      setDraftShopSlug("");
      queryClient.invalidateQueries({ queryKey: ["catalog", "shops"] });
    },
  });

  const orderTotals = useMemo(
    () => ({
      pending: orders.filter((order) => order.status === "pending_payment")
        .length,
      paid: orders.filter((order) => order.payment_status === "paid").length,
      revenue: orders.reduce(
        (sum, order) =>
          sum + (order.payment_status === "paid" ? order.total_amount : 0),
        0,
      ),
    }),
    [orders],
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap gap-2">
        {navItems.map((item) => (
          // next/link, not <a>: these are internal routes, and a raw anchor
          // tears down the whole admin shell on every tab switch.
          <Link
            key={item.href}
            href={item.href}
            aria-current={item.section === section ? "page" : undefined}
            className={`rounded-lg border px-3.5 py-2 text-sm font-medium transition ${
              item.section === section
                ? "border-brand-500 bg-brand-50 text-brand-700 dark:border-brand-400 dark:bg-brand-500/15 dark:text-brand-200"
                : "border-gray-200 bg-white text-gray-600 hover:bg-gray-50 dark:border-gray-800 dark:bg-gray-900 dark:text-gray-300"
            }`}
          >
            {item.label}
          </Link>
        ))}
      </div>

      {loadError ? (
        <div
          role="alert"
          className="text-head-sm rounded-xl border border-red-300 bg-red-50 p-4 text-red-700 dark:border-red-700 dark:bg-red-900/20 dark:text-red-300"
        >
          {getApiErrorMessage(loadError, "Couldn't load the catalog.")} The
          tables below may be incomplete.
        </div>
      ) : null}

      {section === "overview" ? (
        <div className="grid gap-4 md:grid-cols-4">
          <SummaryTile
            label="Published banners"
            value={banners.filter((b) => b.status === "published").length}
          />
          <SummaryTile
            label="Visible shops"
            value={shops.filter((s) => s.shop_visible).length}
          />
          <SummaryTile label="Products" value={products.length} />
          <SummaryTile
            label="Paid revenue"
            value={money(orderTotals.revenue, orders[0]?.currency || "THB")}
          />
        </div>
      ) : null}

      {section === "banners" || section === "overview" ? (
        <Panel
          title="Banners"
          action={
            canWriteBanners ? (
              <InlineCreate
                value={draftBannerTitle}
                onChange={setDraftBannerTitle}
                placeholder="Draft banner title"
                onSubmit={() => createBanner.mutate()}
                disabled={!draftBannerTitle || createBanner.isPending}
              />
            ) : null
          }
        >
          {!mayMutateGlobal ? (
            <p className="mb-3 text-xs text-gray-500 dark:text-gray-400">
              You have read-only access. Country teams cannot change worldwide
              catalog banners. Ask HQ or a region lead with Catalog permission.
            </p>
          ) : null}
          <BannerTable banners={banners} />
        </Panel>
      ) : null}

      {section === "shops" || section === "overview" ? (
        <Panel
          title="Shops"
          action={
            canManageCatalog ? (
              <ShopCreate
                brands={shops}
                brandId={draftShopBrandId}
                onBrandChange={setDraftShopBrandId}
                slug={draftShopSlug}
                onSlugChange={setDraftShopSlug}
                onSubmit={() => createShop.mutate()}
                disabled={
                  !draftShopBrandId || !draftShopSlug || createShop.isPending
                }
              />
            ) : null
          }
        >
          <ShopTable shops={shops} canManage={canManageCatalog} />
        </Panel>
      ) : null}

      {section === "products" ||
      section === "inventory" ||
      section === "overview" ? (
        <Panel
          title={section === "inventory" ? "Inventory" : "Products"}
          action={
            section !== "inventory" && canManageCatalog ? (
              <InlineCreate
                value={draftProductTitle}
                onChange={setDraftProductTitle}
                placeholder="Draft product title"
                onSubmit={() => createProduct.mutate()}
                disabled={
                  !draftProductTitle || createProduct.isPending || !shops.length
                }
              />
            ) : null
          }
        >
          <ProductTable
            products={products}
            inventoryOnly={section === "inventory"}
          />
        </Panel>
      ) : null}

      {section === "orders" || section === "overview" ? (
        <Panel title="Orders">
          <OrderTable
            orders={orders}
            canManage={canManageOrders}
            canRefund={canRefund}
          />
        </Panel>
      ) : null}
    </div>
  );
}

function SummaryTile({
  label,
  value,
}: {
  label: string;
  value: string | number;
}) {
  return (
    <div className="rounded-2xl border border-gray-200 bg-white p-5 dark:border-gray-800 dark:bg-white/[0.03]">
      <div className="text-sm text-gray-500 dark:text-gray-400">{label}</div>
      <div className="mt-2 text-2xl font-semibold text-gray-900 dark:text-white/90">
        {value}
      </div>
    </div>
  );
}

function Panel({
  title,
  action,
  children,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="rounded-2xl border border-gray-200 bg-white dark:border-gray-800 dark:bg-white/[0.03]">
      <div className="flex flex-col gap-3 border-b border-gray-100 px-5 py-4 sm:flex-row sm:items-center sm:justify-between dark:border-gray-800">
        <h2 className="text-base font-semibold text-gray-900 dark:text-white/90">
          {title}
        </h2>
        {action}
      </div>
      <div className="p-5">{children}</div>
    </section>
  );
}

function InlineCreate(props: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  onSubmit: () => void;
  disabled: boolean;
}) {
  return (
    <div className="flex w-full gap-2 sm:w-auto">
      <input
        value={props.value}
        onChange={(event) => props.onChange(event.target.value)}
        placeholder={props.placeholder}
        className="focus:border-brand-500 focus:ring-brand-500/10 h-11 min-w-0 flex-1 rounded-lg border border-gray-200 bg-white px-3 text-sm text-gray-900 outline-none focus:ring-2 dark:border-gray-800 dark:bg-gray-900 dark:text-white"
      />
      <button
        type="button"
        onClick={props.onSubmit}
        disabled={props.disabled}
        className="bg-brand-500 hover:bg-brand-600 disabled:bg-brand-300 h-11 rounded-lg px-4 text-sm font-medium text-white disabled:cursor-not-allowed"
      >
        Add
      </button>
    </div>
  );
}

function ShopCreate(props: {
  brands: CatalogShop[];
  brandId: string;
  onBrandChange: (value: string) => void;
  slug: string;
  onSlugChange: (value: string) => void;
  onSubmit: () => void;
  disabled: boolean;
}) {
  return (
    <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row">
      <select
        value={props.brandId}
        onChange={(event) => props.onBrandChange(event.target.value)}
        aria-label="Brand"
        className="focus:border-brand-500 focus:ring-brand-500/10 h-11 min-w-0 flex-1 rounded-lg border border-gray-200 bg-white px-3 text-sm text-gray-900 outline-none focus:ring-2 dark:border-gray-800 dark:bg-gray-900 dark:text-white"
      >
        <option value="">Select brand…</option>
        {props.brands.map((brand) => (
          <option key={brand._id} value={brand._id}>
            {brand.brand_name}
          </option>
        ))}
      </select>
      <input
        value={props.slug}
        onChange={(event) => props.onSlugChange(event.target.value)}
        placeholder="Shop slug"
        aria-label="Shop slug"
        className="focus:border-brand-500 focus:ring-brand-500/10 h-11 min-w-0 flex-1 rounded-lg border border-gray-200 bg-white px-3 text-sm text-gray-900 outline-none focus:ring-2 dark:border-gray-800 dark:bg-gray-900 dark:text-white"
      />
      <button
        type="button"
        onClick={props.onSubmit}
        disabled={props.disabled}
        className="bg-brand-500 hover:bg-brand-600 disabled:bg-brand-300 h-11 rounded-lg px-4 text-sm font-medium text-white disabled:cursor-not-allowed"
      >
        Create shop
      </button>
    </div>
  );
}

function BannerTable({ banners }: { banners: CatalogBanner[] }) {
  const cardList = useAdminCardList();
  if (!banners.length) return <EmptyState label="banners" />;
  if (cardList) {
    return (
      <div className="flex flex-col gap-3">
        {banners.map((banner) => (
          <AdminListCard
            key={banner._id}
            title={banner.title}
            status={<StatusPill status={banner.status} />}
            facts={[
              { label: "Placement", value: banner.placement },
              { label: "Target", value: banner.cta_type || "none" },
            ]}
          />
        ))}
      </div>
    );
  }
  return (
    <div className={ADMIN_TABLE_SCROLL_CLASS}>
      <table className="min-w-full text-left text-sm">
        <thead className="text-xs text-gray-500 uppercase dark:text-gray-400">
          <tr>
            <th className="px-3 py-2">Title</th>
            <th className="px-3 py-2">Placement</th>
            <th className="px-3 py-2">Target</th>
            <th className="px-3 py-2">Priority</th>
            <th className="px-3 py-2">Status</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
          {banners.map((banner) => (
            <tr key={banner._id}>
              <td className="px-3 py-3 font-medium text-gray-900 dark:text-white/90">
                {banner.title}
              </td>
              <td className="px-3 py-3 text-gray-600 dark:text-gray-300">
                {banner.placement}
              </td>
              <td className="px-3 py-3 text-gray-600 dark:text-gray-300">
                {banner.cta_type || "none"}
              </td>
              <td className="px-3 py-3 text-gray-600 dark:text-gray-300">
                {banner.priority ?? 0}
              </td>
              <td className="px-3 py-3">
                <StatusPill status={banner.status} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ShopTable({
  shops,
  canManage,
}: {
  shops: CatalogShop[];
  canManage: boolean;
}) {
  const cardList = useAdminCardList();
  if (!shops.length) return <EmptyState label="shops" />;
  if (cardList) {
    return (
      <div className="flex flex-col gap-3">
        {shops.map((shop) => (
          <AdminListCard
            key={shop._id}
            title={shop.brand_name}
            subtitle={shop.shop_slug || shop.brand_slug}
            status={<StatusPill status={shop.shop_status || "draft"} />}
            facts={[
              { label: "Visible", value: shop.shop_visible ? "Yes" : "No" },
              {
                label: "Owner",
                value: shop.fulfillment_owner || "gogocash",
              },
            ]}
            actions={
              <Link
                href={`/brands/parent/${shop._id}`}
                className="text-head-sm text-brand-700 dark:text-brand-400 hover:underline"
              >
                Attach tracking
              </Link>
            }
          />
        ))}
        {!canManage ? (
          <p className="mt-3 text-xs text-gray-500 dark:text-gray-400">
            Current role can preview shops but cannot edit catalog records.
          </p>
        ) : null}
      </div>
    );
  }
  return (
    <div className={ADMIN_TABLE_SCROLL_CLASS}>
      <table className="min-w-full text-left text-sm">
        <thead className="text-xs text-gray-500 uppercase dark:text-gray-400">
          <tr>
            <th className="px-3 py-2">Brand</th>
            <th className="px-3 py-2">Shop slug</th>
            <th className="px-3 py-2">Visible</th>
            <th className="px-3 py-2">Status</th>
            <th className="px-3 py-2">Owner</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
          {shops.map((shop) => (
            <tr key={shop._id}>
              <td className="px-3 py-3 font-medium text-gray-900 dark:text-white/90">
                <Link
                  href={`/brands/parent/${shop._id}`}
                  className="text-brand-700 dark:text-brand-400 hover:underline"
                >
                  {shop.brand_name}
                </Link>
              </td>
              <td className="px-3 py-3 text-gray-600 dark:text-gray-300">
                {shop.shop_slug || shop.brand_slug}
              </td>
              <td className="px-3 py-3 text-gray-600 dark:text-gray-300">
                {shop.shop_visible ? "Yes" : "No"}
              </td>
              <td className="px-3 py-3">
                <StatusPill status={shop.shop_status || "draft"} />
              </td>
              <td className="px-3 py-3 text-gray-600 dark:text-gray-300">
                {shop.fulfillment_owner || "gogocash"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {!canManage ? (
        <p className="mt-3 text-xs text-gray-500 dark:text-gray-400">
          Current role can preview shops but cannot edit catalog records.
        </p>
      ) : null}
    </div>
  );
}

function ProductTable({
  products,
  inventoryOnly,
}: {
  products: CatalogProduct[];
  inventoryOnly: boolean;
}) {
  const cardList = useAdminCardList();
  if (!products.length) return <EmptyState label="products" />;
  if (cardList) {
    return (
      <div className="flex flex-col gap-3">
        {products.map((product) => {
          const available = Math.max(
            0,
            product.inventory_quantity - (product.reserved_quantity ?? 0),
          );
          return (
            <AdminListCard
              key={product._id}
              title={product.title}
              subtitle={product.default_sku}
              status={
                !inventoryOnly ? (
                  <StatusPill status={product.status} />
                ) : undefined
              }
              facts={[
                {
                  label: "Price",
                  value: money(product.price_amount, product.currency),
                },
                { label: "Available", value: String(available) },
              ]}
            />
          );
        })}
      </div>
    );
  }
  return (
    <div className={ADMIN_TABLE_SCROLL_CLASS}>
      <table className="min-w-full text-left text-sm">
        <thead className="text-xs text-gray-500 uppercase dark:text-gray-400">
          <tr>
            <th className="px-3 py-2">Product</th>
            <th className="px-3 py-2">SKU</th>
            <th className="px-3 py-2">Price</th>
            <th className="px-3 py-2">Available</th>
            {!inventoryOnly ? <th className="px-3 py-2">Status</th> : null}
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
          {products.map((product) => {
            const available = Math.max(
              0,
              product.inventory_quantity - (product.reserved_quantity ?? 0),
            );
            return (
              <tr key={product._id}>
                <td className="px-3 py-3 font-medium text-gray-900 dark:text-white/90">
                  {product.title}
                </td>
                <td className="px-3 py-3 text-gray-600 dark:text-gray-300">
                  {product.default_sku}
                </td>
                <td className="px-3 py-3 text-gray-600 dark:text-gray-300">
                  {money(product.price_amount, product.currency)}
                </td>
                <td className="px-3 py-3 text-gray-600 dark:text-gray-300">
                  {available}
                </td>
                {!inventoryOnly ? (
                  <td className="px-3 py-3">
                    <StatusPill status={product.status} />
                  </td>
                ) : null}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function OrderTable({
  orders,
  canManage,
  canRefund,
}: {
  orders: CommerceOrder[];
  canManage: boolean;
  canRefund: boolean;
}) {
  const cardList = useAdminCardList();
  if (!orders.length) return <EmptyState label="orders" />;
  if (cardList) {
    return (
      <div className="flex flex-col gap-3">
        {orders.map((order) => (
          <AdminListCard
            key={order._id}
            title={order.order_number}
            subtitle={order.user_id}
            status={<span>{order.status}</span>}
            facts={[
              { label: "Payment", value: String(order.payment_status ?? "—") },
              {
                label: "Total",
                value: money(order.total_amount, order.currency),
              },
            ]}
          />
        ))}
      </div>
    );
  }
  return (
    <div className={ADMIN_TABLE_SCROLL_CLASS}>
      <table className="min-w-full text-left text-sm">
        <thead className="text-xs text-gray-500 uppercase dark:text-gray-400">
          <tr>
            <th className="px-3 py-2">Order</th>
            <th className="px-3 py-2">Customer</th>
            <th className="px-3 py-2">Payment</th>
            <th className="px-3 py-2">Total</th>
            <th className="px-3 py-2">Status</th>
            <th className="px-3 py-2">Actions</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
          {orders.map((order) => (
            <tr key={order._id}>
              <td className="px-3 py-3 font-medium text-gray-900 dark:text-white/90">
                {order.order_number}
              </td>
              <td className="px-3 py-3 text-gray-600 dark:text-gray-300">
                {order.user_id}
              </td>
              <td className="px-3 py-3 text-gray-600 dark:text-gray-300">
                {order.payment_status}
              </td>
              <td className="px-3 py-3 text-gray-600 dark:text-gray-300">
                {money(order.total_amount, order.currency)}
              </td>
              <td className="px-3 py-3">
                <StatusPill status={order.status} />
              </td>
              <td className="px-3 py-3 text-xs text-gray-500 dark:text-gray-400">
                {canManage ? "Fulfillment enabled" : "Read only"}
                {canRefund ? " / Refund enabled" : ""}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
