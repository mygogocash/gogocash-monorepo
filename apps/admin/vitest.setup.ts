// The /vitest entrypoint both calls expect.extend AND augments vitest's
// Assertion interface, so jest-dom matchers type-check under tsc --noEmit
// (the previous manual `expect.extend(matchers)` only registered them at
// runtime, leaving 85 TS2339s across the test suites).
import "@testing-library/jest-dom/vitest";
import { vi } from "vitest";

// Send to Super Admin (#5710 E7): opening "Report this problem" asks the server
// whether an address is set. A test that opens the panel must never reach a
// network: happy-dom would try http://localhost:3000, print ECONNREFUSED, and a
// reply that landed late made a test depend on timing (a pending request is
// shared between tests). So every test gets the four routes stubbed, the
// availability read answering "no address set", which is also what a new
// database says. A test that needs another answer mocks the module itself
// (ReportProblem.send.test.tsx, ProblemReportEmailCard.test.tsx) and the test of
// the module itself un-mocks it (problemReportsApi.test.ts). The E3 test "sends
// nothing" pins that this stub is in place.
vi.mock("@/lib/problemReportsApi", () => ({
  fetchProblemReportAvailability: vi.fn(async () => ({ available: false })),
  fetchProblemReportEmail: vi.fn(async () => ({
    email: null,
    updated_at: null,
  })),
  saveProblemReportEmail: vi.fn(async (email: string | null) => ({
    email,
    updated_at: null,
  })),
  postProblemReport: vi.fn(async () => ({
    ok: true,
    report_id: "000000000000000000000000",
  })),
}));

// Web Storage polyfill for the test realm. happy-dom DOES implement
// localStorage/sessionStorage, but vitest never copies them onto the test
// global: Node 22+ exposes an inert experimental `localStorage` global
// (`'localStorage' in globalThis` is true, value undefined, gated behind
// `--localstorage-file`), so vitest's global-copy filter treats the key as
// "already present" and skips happy-dom's real Storage. jsdom hits the same
// filter, so swapping test environments would not help — the fix belongs here.
// Without it, every suite touching storage dies with "Cannot read properties of
// undefined (reading 'clear')". Contract pinned by webStorage.env.test.ts.
function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  const storage = {
    get length(): number {
      return store.size;
    },
    clear(): void {
      store.clear();
    },
    getItem(key: string): string | null {
      return store.has(key) ? (store.get(key) as string) : null;
    },
    key(index: number): string | null {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string): void {
      store.delete(String(key));
    },
    setItem(key: string, value: string): void {
      store.set(String(key), String(value));
    },
  };
  return storage as unknown as Storage;
}

// True only when `name` is ALREADY a real, working Storage installed as a data
// property. Node's inert global is an ACCESSOR (a getter that warns and yields
// undefined); we read the descriptor rather than the value, so we detect it
// without invoking the getter — neither emitting the ExperimentalWarning nor
// clobbering a genuine Storage that a future vitest/happy-dom might populate.
function hasWorkingStorage(target: object, name: string): boolean {
  const desc = Object.getOwnPropertyDescriptor(target, name);
  if (!desc || !("value" in desc)) return false;
  const value = desc.value as { clear?: unknown } | undefined;
  return typeof value?.clear === "function";
}

// Install a distinct instance per storage type on globalThis (and on `window`
// when it is a separate object) so both `localStorage.*` and
// `window.localStorage.*` access paths share one backing store. Only fills a
// genuine gap — a real Storage already on the target is left untouched.
function installWebStorage(name: "localStorage" | "sessionStorage"): void {
  const storage = createMemoryStorage();
  const targets: Array<Record<string, unknown>> = [
    globalThis as unknown as Record<string, unknown>,
  ];
  const win = (globalThis as { window?: unknown }).window;
  if (win && win !== globalThis) {
    targets.push(win as Record<string, unknown>);
  }
  for (const target of targets) {
    if (hasWorkingStorage(target, name)) continue;
    try {
      Object.defineProperty(target, name, {
        value: storage,
        configurable: true,
        writable: true,
      });
    } catch {
      target[name] = storage;
    }
  }
}

installWebStorage("localStorage");
installWebStorage("sessionStorage");

// Web Animations off in happy-dom, so the kit's `motion` parts (#5709 M2)
// animate frame by frame, as motion does in a browser without them. happy-dom's
// own `Element.animate` never finishes a transform, and when motion cancels an
// animation it rejects the `finished` promise without marking it handled (the
// spec marks it handled), which vitest reports as an unhandled error and fails
// the run. Contract pinned by src/redesign/ui/MotionRoot.test.tsx.
const testWindow = (
  globalThis as { window?: { Element?: { prototype: object } } }
).window;
if (testWindow?.Element && "animate" in testWindow.Element.prototype) {
  delete (testWindow.Element.prototype as { animate?: unknown }).animate;
}

// blur() as a browser runs it: it lets go of the focused element even when
// that element is a disabled control (a decision's button while its request
// runs). happy-dom refuses, so focus stayed inside a closed kit part that
// slides out (#5709 M2, review round 3 of PR #5748). The control is enabled
// only for the call, so happy-dom's own blur sends blur and focusout. Contract
// pinned by src/redesign/ui/MotionRoot.test.tsx.
type BlurTarget = {
  blur: () => void;
  disabled?: unknown;
  ownerDocument: unknown;
};
const htmlElement = (
  globalThis as {
    window?: { HTMLElement?: { prototype: BlurTarget } };
  }
).window?.HTMLElement?.prototype;
if (htmlElement) {
  const nativeBlur = htmlElement.blur;
  htmlElement.blur = function blur(this: BlurTarget) {
    const owner = this.ownerDocument as { activeElement?: unknown } | null;
    if (this.disabled !== true || owner?.activeElement !== this) {
      nativeBlur.call(this);
      return;
    }
    this.disabled = false;
    try {
      nativeBlur.call(this);
    } finally {
      this.disabled = true;
    }
  };
}
