// Test stub for posthog-js used by the render-test config when the web
// createPostHogClient path is exercised. Spy-able like the RN stub.
//
// Consent follows posthog-js 1.438.12. posthog-reset-consent-contract.test.ts
// runs the same sequences against the real package, so a drift shows up there:
// - opt_in_capturing() stores "granted"; opt_out_capturing() stores "denied".
// - reset() removes the stored value ("pending") and clears persistence
//   (posthog-core.js _reset: consent.reset(), persistence.clear()).
// - "pending" counts as opted out when init got opt_out_capturing_by_default
//   (consent.js isRejected), and so does an uninitialised client.
// - capture() returns early while opted out (posthog-core.js capture), so
//   `sent` holds only what the real SDK would have queued. `calls` keeps every
//   call, dropped or not.
// - A capture that is not dropped stores the landing pair once
//   (persistence.set_initial_person_info, register_once). The $opt_in capture
//   inside opt_in_capturing() is such a capture.

type StubCall = { method: string; args: unknown[] };
type StubConsent = "pending" | "granted" | "denied";
type LandingPair = { r: unknown; u: unknown };

const INITIAL_PERSON_INFO = "$initial_person_info";

const state = {
  initialized: false,
  consent: "pending" as StubConsent,
  optedOutByDefault: false,
  recording: false,
  calls: [] as StubCall[],
  /** Captures made while not opted out. */
  sent: [] as StubCall[],
  /** What posthog-js would read from the page when it first stores a pair. */
  landingPair: null as LandingPair | null,
  apiKey: "" as string,
  options: null as unknown,
  featureFlags: {} as Record<string, string | boolean | undefined>,
  featureFlagCallbacks: new Set<() => void>(),
  properties: {} as Record<string, unknown>,
  get optedOut(): boolean {
    return isOptedOut();
  },
};

function isOptedOut(): boolean {
  return (
    !state.initialized ||
    state.consent === "denied" ||
    (state.consent === "pending" && state.optedOutByDefault)
  );
}

function storeLandingPairOnce(): void {
  if (!state.landingPair || INITIAL_PERSON_INFO in state.properties) return;
  state.properties[INITIAL_PERSON_INFO] = { ...state.landingPair };
}

function record(method: string, args: unknown[]): void {
  state.calls.push({ method, args });
}

const posthog = {
  init(apiKey: string, options?: unknown): void {
    record("init", [apiKey, options]);
    state.initialized = true;
    state.apiKey = apiKey;
    state.options = options;
    state.optedOutByDefault = Boolean(
      options &&
        typeof options === "object" &&
        "opt_out_capturing_by_default" in options &&
        (options as { opt_out_capturing_by_default?: boolean })
          .opt_out_capturing_by_default,
    );
  },
  capture(...args: unknown[]): void {
    record("capture", args);
    if (isOptedOut()) return;
    storeLandingPairOnce();
    state.sent.push({ method: "capture", args });
  },
  captureException(...args: unknown[]): void {
    record("captureException", args);
  },
  identify(...args: unknown[]): void {
    record("identify", args);
  },
  reset(...args: unknown[]): void {
    record("reset", args);
    state.consent = "pending";
    state.properties = {};
  },
  opt_in_capturing(...args: unknown[]): void {
    record("opt_in_capturing", args);
    state.consent = "granted";
    storeLandingPairOnce();
  },
  opt_out_capturing(...args: unknown[]): void {
    record("opt_out_capturing", args);
    state.consent = "denied";
  },
  has_opted_in_capturing(): boolean {
    return !isOptedOut();
  },
  has_opted_out_capturing(): boolean {
    return isOptedOut();
  },
  startSessionRecording(...args: unknown[]): void {
    record("startSessionRecording", args);
    state.recording = true;
  },
  stopSessionRecording(...args: unknown[]): void {
    record("stopSessionRecording", args);
    state.recording = false;
  },
  sessionRecordingStarted(): boolean {
    return state.recording;
  },
  getFeatureFlag(...args: unknown[]): string | boolean | undefined {
    record("getFeatureFlag", args);
    return state.featureFlags[args[0] as string];
  },
  onFeatureFlags(callback: () => void): () => void {
    record("onFeatureFlags", [callback]);
    state.featureFlagCallbacks.add(callback);
    return () => {
      record("unsubscribeFeatureFlags", [callback]);
      state.featureFlagCallbacks.delete(callback);
    };
  },
  displaySurvey(...args: unknown[]): void {
    record("displaySurvey", args);
  },
  getSurveys(callback?: (surveys: unknown[]) => void): unknown[] {
    record("getSurveys", [callback]);
    callback?.([]);
    return [];
  },
  get_property(name: string): unknown {
    return state.properties[name];
  },
  register(properties: Record<string, unknown>): void {
    record("register", [properties]);
    Object.assign(state.properties, properties);
  },
  __notifyFeatureFlags(): void {
    for (const callback of state.featureFlagCallbacks) callback();
  },
  /** Test helpers */
  __setProperty(name: string, value: unknown): void {
    state.properties[name] = value;
  },
  /** The landing page and referrer posthog-js reads when it first stores a pair. */
  __setLandingPair(pair: LandingPair | null): void {
    state.landingPair = pair;
  },
  __reset(): void {
    state.initialized = false;
    state.consent = "pending";
    state.optedOutByDefault = false;
    state.recording = false;
    state.calls = [];
    state.sent = [];
    state.landingPair = null;
    state.apiKey = "";
    state.options = null;
    state.featureFlags = {};
    state.featureFlagCallbacks = new Set();
    state.properties = {};
  },
  __getState() {
    return state;
  },
};

export default posthog;
export { posthog };
export const DisplaySurveyType = {
  Popover: "popover",
  Inline: "inline",
} as const;
