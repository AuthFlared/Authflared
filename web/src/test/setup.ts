import "@testing-library/jest-dom/vitest";

// Node 25+ ships its own experimental `localStorage`, which shadows jsdom's and is unusable without --localstorage-file.
// If that has happened, replace it with a small in-memory Storage so the tests behave the same on every Node version.
if (typeof window.localStorage?.clear !== "function") {
  const items = new Map<string, string>();
  const storage = {
    get length() {
      return items.size;
    },
    key: (index: number) => [...items.keys()][index] ?? null,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, String(value)),
    removeItem: (key: string) => void items.delete(key),
    clear: () => items.clear(),
  };
  Object.defineProperty(window, "localStorage", { value: storage, configurable: true });
  Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });
}
