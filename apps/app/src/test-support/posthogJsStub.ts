// Test stub for posthog-js used by the render-test config when the web
// createPostHogClient path is exercised. Spy-able like the RN stub.

type StubCall = { method: string; args: unknown[] };

const state = {
  initialized: false,
  optedOut: true,
  recording: false,
  calls: [] as StubCall[],
  apiKey: "" as string,
  options: null as unknown,
  featureFlags: {} as Record<string, string | boolean | undefined>,
  featureFlagCallbacks: new Set<() => void>(),
  properties: {} as Record<string, unknown>,
};

function record(method: string, args: unknown[]): void {
  state.calls.push({ method, args });
}

const posthog = {
  init(apiKey: string, options?: unknown): void {
    record("init", [apiKey, options]);
    state.initialized = true;
    state.apiKey = apiKey;
    state.options = options;
    state.optedOut = Boolean(
      options &&
        typeof options === "object" &&
        "opt_out_capturing_by_default" in options &&
        (options as { opt_out_capturing_by_default?: boolean })
          .opt_out_capturing_by_default,
    );
  },
  capture(...args: unknown[]): void {
    record("capture", args);
  },
  captureException(...args: unknown[]): void {
    record("captureException", args);
  },
  identify(...args: unknown[]): void {
    record("identify", args);
  },
  reset(...args: unknown[]): void {
    record("reset", args);
  },
  opt_in_capturing(...args: unknown[]): void {
    record("opt_in_capturing", args);
    state.optedOut = false;
  },
  opt_out_capturing(...args: unknown[]): void {
    record("opt_out_capturing", args);
    state.optedOut = true;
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
  __reset(): void {
    state.initialized = false;
    state.optedOut = true;
    state.recording = false;
    state.calls = [];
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
