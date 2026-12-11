import {
  createContext,
  useCallback,
  useContext,
  useState,
  useSyncExternalStore,
  type Dispatch,
  type MutableRefObject,
  type ReactNode,
  type SetStateAction,
} from "react";

/*
 * State a screen keeps when its layout swaps at a breakpoint.
 *
 * Several screens draw one tree below the desktop line (1024dp, the phone
 * "guide" designs) and another above it. Crossing the line remounts everything
 * under the swap: a tablet turned sideways, a foldable opened, a split-screen or
 * browser resize. Plain useState and useRef values go with the old tree, which
 * loses typed text and, worse, the in-flight flag that stops a second submit
 * while the first request still runs.
 *
 * ScreenStateScope sits on the screen, above the swap, and owns a keyed store.
 * useScreenState and useScreenRef keep their values in that store, so the tree
 * drawn after the swap reads the same values, and a request that finishes after
 * its tree has gone still updates the tree that replaced it.
 *
 * Outside a scope both hooks behave like useState and useRef.
 * A key names one value per scope: two components that use the same key share it.
 */

type Listener = () => void;

export type ScreenStateStore = {
  get(key: string): unknown;
  has(key: string): boolean;
  /** Stores a first value without notifying; a key that already has one keeps it. */
  init(key: string, value: unknown): void;
  set(key: string, value: unknown): void;
  subscribe(key: string, listener: Listener): () => void;
};

export function createScreenStateStore(): ScreenStateStore {
  const values = new Map<string, unknown>();
  const listeners = new Map<string, Set<Listener>>();
  return {
    get: (key) => values.get(key),
    has: (key) => values.has(key),
    init(key, value) {
      if (!values.has(key)) values.set(key, value);
    },
    set(key, value) {
      if (values.has(key) && Object.is(values.get(key), value)) return;
      values.set(key, value);
      for (const listener of listeners.get(key) ?? []) listener();
    },
    subscribe(key, listener) {
      let keyListeners = listeners.get(key);
      if (!keyListeners) {
        keyListeners = new Set();
        listeners.set(key, keyListeners);
      }
      const added = keyListeners;
      added.add(listener);
      return () => {
        added.delete(listener);
      };
    },
  };
}

const ScreenStateContext = createContext<ScreenStateStore | null>(null);

/**
 * One store per name, made on first use and kept by the returned function. A
 * screen whose scope is keyed by account holds one of these for as long as it
 * stays mounted and passes the account's store to the scope: another account
 * starts empty, and an account that comes back finds its own values, including
 * the lock of a request it still has running, which then settles into them.
 */
export function createScreenStateStores(): (name: string) => ScreenStateStore {
  const stores = new Map<string, ScreenStateStore>();
  return (name) => {
    let store = stores.get(name);
    if (!store) {
      store = createScreenStateStore();
      stores.set(name, store);
    }
    return store;
  };
}

/**
 * Owns the screen's store for as long as the screen stays mounted, or uses the
 * store it is given (see createScreenStateStores).
 */
export function ScreenStateScope({
  children,
  store: givenStore,
}: {
  children: ReactNode;
  store?: ScreenStateStore;
}) {
  const [ownStore] = useState(createScreenStateStore);
  const store = givenStore ?? ownStore;
  return (
    <ScreenStateContext.Provider value={store}>
      {children}
    </ScreenStateContext.Provider>
  );
}

function useScreenStateStore(): ScreenStateStore {
  const scoped = useContext(ScreenStateContext);
  // Outside a scope each component keeps its own store, as useState would.
  const [own] = useState(createScreenStateStore);
  return scoped ?? own;
}

/** useState whose value survives a remount inside the nearest ScreenStateScope. */
export function useScreenState<T>(
  key: string,
  initial: T | (() => T),
): [T, Dispatch<SetStateAction<T>>] {
  const store = useScreenStateStore();
  if (!store.has(key)) {
    store.init(
      key,
      typeof initial === "function" ? (initial as () => T)() : initial,
    );
  }
  const subscribe = useCallback(
    (listener: Listener) => store.subscribe(key, listener),
    [store, key],
  );
  const read = useCallback(() => store.get(key) as T, [store, key]);
  const value = useSyncExternalStore(subscribe, read, read);
  const setValue = useCallback<Dispatch<SetStateAction<T>>>(
    (next) => {
      const previous = store.get(key) as T;
      store.set(
        key,
        typeof next === "function"
          ? (next as (value: T) => T)(previous)
          : next,
      );
    },
    [store, key],
  );
  return [value, setValue];
}

/** useRef whose object survives a remount inside the nearest ScreenStateScope. */
export function useScreenRef<T>(key: string, initial: T): MutableRefObject<T> {
  const store = useScreenStateStore();
  store.init(key, { current: initial });
  return store.get(key) as MutableRefObject<T>;
}
