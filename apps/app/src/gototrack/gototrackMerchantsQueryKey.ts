export function resolveGoGoTrackMerchantsQueryKey(apiUrl: string, country: string) {
  return ["gototrack-merchants", apiUrl, country] as const;
}

export function resolveGoGoTrackMerchantsOverrideQueryKey(api: object) {
  return ["gototrack-merchants", "override", api] as const;
}
