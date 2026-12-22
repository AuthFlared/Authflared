const VERSION = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/;

/** Released versions are plain `major.minor.patch`. Anything else, such as a pre-release, is not one. */
export const isVersion = (value: unknown): value is string => typeof value === "string" && VERSION.test(value);

/** Whether version `a` came after version `b`. */
export function isNewer(a: string, b: string): boolean {
  const [left, right] = [a.split(".").map(Number), b.split(".").map(Number)];
  const index = left.findIndex((part, i) => part !== right[i]);
  return index !== -1 && left[index] > right[index];
}
