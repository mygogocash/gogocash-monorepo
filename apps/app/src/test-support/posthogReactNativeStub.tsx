import { createElement, Fragment, type ReactNode } from "react";

// Test stub for posthog-react-native used ONLY by the render-test config. The real
// package ships source with a value-position `typeof` type alias that the render
// config's rolldown/oxc TS-stripping transform rejects ("Unexpected token
// 'typeof'", though tsc accepts it) — the same class of issue handled for
// phosphor-react-native and CustomerDesktopFooterSlot.
//
// usePostHog() returns undefined here (no client), which exercises the production
// "no PostHog key configured" branch. Event helpers ignore their client arg and
// go through the bus. PostHogProvider is a passthrough (AppProviders imports it).
//
// PostHog is a spy-able constructor for native-client factory tests
// (create-posthog-client.render.test.tsx). Render suites that need a controllable
// capture path should mock trackClientEvent / doMock the class — do NOT wire
// usePostHog() to return instances here, or every screen mount starts "tracking".
// Never bundled into the app.

type StubCall = { method: string; args: unknown[] };

export class PostHog {
  static instances: PostHog[] = [];
  static lastInstance: PostHog | null = null;

  readonly apiKey: string;
  readonly options: unknown;
  readonly calls: StubCall[] = [];
  readonly persisted: Record<string, unknown> = {};
  readonly featureFlagCallbacks = new Set<() => void>();

  constructor(apiKey: string, options?: unknown) {
    this.apiKey = apiKey;
    this.options = options;
    PostHog.instances.push(this);
    PostHog.lastInstance = this;
  }

  static resetInstances(): void {
    PostHog.instances = [];
    PostHog.lastInstance = null;
  }

  private record(method: string, args: unknown[]): void {
    this.calls.push({ method, args });
  }

  capture(...args: unknown[]): void {
    this.record("capture", args);
  }

  captureException(...args: unknown[]): void {
    this.record("captureException", args);
  }

  identify(...args: unknown[]): void {
    this.record("identify", args);
  }

  reset(...args: unknown[]): void {
    this.record("reset", args);
  }

  screen(...args: unknown[]): void {
    this.record("screen", args);
  }

  debug(...args: unknown[]): void {
    this.record("debug", args);
  }

  flush(...args: unknown[]): void {
    this.record("flush", args);
  }

  optIn(...args: unknown[]): void {
    this.record("optIn", args);
  }

  optOut(...args: unknown[]): void {
    this.record("optOut", args);
  }

  shutdown(...args: unknown[]): Promise<void> {
    this.record("shutdown", args);
    return Promise.resolve();
  }

  setPersistedProperty(key: string, value: unknown): void {
    this.record("setPersistedProperty", [key, value]);
    this.persisted[key] = value;
  }

  getPersistedProperty(key: string): unknown {
    return this.persisted[key];
  }

  readonly featureFlags: Record<string, string | boolean | undefined> = {};
  surveysToReturn: unknown[] = [];

  getFeatureFlag(key: string): string | boolean | undefined {
    this.record("getFeatureFlag", [key]);
    return this.featureFlags[key];
  }

  async getSurveys(): Promise<unknown[]> {
    this.record("getSurveys", []);
    return this.surveysToReturn;
  }

  onFeatureFlags(callback: () => void): () => void {
    this.record("onFeatureFlags", [callback]);
    this.featureFlagCallbacks.add(callback);
    return () => {
      this.record("unsubscribeFeatureFlags", [callback]);
      this.featureFlagCallbacks.delete(callback);
    };
  }

  notifyFeatureFlags(): void {
    for (const callback of this.featureFlagCallbacks) callback();
  }
}

export function usePostHog(): undefined {
  return undefined;
}

export function PostHogProvider({ children }: { children?: ReactNode }) {
  return createElement(Fragment, null, children);
}

export function PostHogSurveyProvider({ children }: { children?: ReactNode }) {
  return createElement(Fragment, null, children);
}

export default { PostHog, usePostHog, PostHogProvider, PostHogSurveyProvider };
