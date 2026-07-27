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
  /** Test helpers */
  __reset(): void {
    state.initialized = false;
    state.optedOut = true;
    state.recording = false;
    state.calls = [];
    state.apiKey = "";
    state.options = null;
  },
  __getState() {
    return state;
  },
};

export default posthog;
export { posthog };
