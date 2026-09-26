export type GoGoV2DomainId = "home" | "shop" | "earn" | "wallet" | "me";
export type GoGoV2ShellKind = "native" | "mini";

export type GoGoV2Domain = {
  readonly id: GoGoV2DomainId;
  readonly label: string;
  /**
   * Existing stable route used during the incremental migration.
   * Route names can change later without changing the product-domain model.
   */
  readonly href: "/" | "/discover" | "/quest" | "/wallet" | "/profile";
};

export const GO_GO_V2_NATIVE_DOMAINS: readonly GoGoV2Domain[] = [
  { id: "home", label: "Home", href: "/" },
  { id: "shop", label: "Shop", href: "/discover" },
  { id: "earn", label: "Earn", href: "/quest" },
  { id: "wallet", label: "Wallet", href: "/wallet" },
  { id: "me", label: "Me", href: "/profile" },
] as const;

export const GO_GO_V2_MINI_DOMAINS: readonly GoGoV2Domain[] = [
  { id: "home", label: "Home", href: "/" },
  { id: "shop", label: "Shop", href: "/discover" },
  { id: "wallet", label: "Wallet", href: "/wallet" },
  { id: "me", label: "Me", href: "/profile" },
] as const;

export function getGoGoV2Domains(
  shell: GoGoV2ShellKind,
): readonly GoGoV2Domain[] {
  return shell === "mini" ? GO_GO_V2_MINI_DOMAINS : GO_GO_V2_NATIVE_DOMAINS;
}

export function getGoGoV2Domain(
  id: GoGoV2DomainId,
  shell: GoGoV2ShellKind = "native",
): GoGoV2Domain | undefined {
  return getGoGoV2Domains(shell).find((item) => item.id === id);
}
