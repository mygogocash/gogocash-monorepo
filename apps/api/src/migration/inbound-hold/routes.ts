import {
  type InboundStrategy,
  holdListedProviderRoutes,
} from '../../audit/inbound-manifest';

export type HoldRoute = {
  readonly key: string;
  readonly method: string;
  readonly path: string;
  readonly provider: string;
  readonly strategy: InboundStrategy;
};

/** Every hold-listed route from the inbound provider table. */
export function holdListedRoutes(): readonly HoldRoute[] {
  return Object.entries(holdListedProviderRoutes())
    .map(([key, route]) => {
      const space = key.indexOf(' ');
      return {
        key,
        method: key.slice(0, space),
        path: key.slice(space + 1),
        provider: route.provider,
        strategy: route.strategy,
      };
    })
    .sort((a, b) => a.key.localeCompare(b.key));
}

export function isHoldListedRoute(
  method: string,
  path: string,
): HoldRoute | null {
  const key = `${method.toUpperCase()} ${normalizePath(path)}`;
  return holdListedRoutes().find((route) => route.key === key) ?? null;
}

function normalizePath(path: string): string {
  if (!path) return '/';
  const withSlash = path.startsWith('/') ? path : `/${path}`;
  if (withSlash.length > 1 && withSlash.endsWith('/')) {
    return withSlash.slice(0, -1);
  }
  return withSlash;
}
