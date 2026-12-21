// Helpers shared by the repositories. This folder is the only place that talks to D1: routes and
// middleware receive repositories, never the database binding, and every statement goes through here.

/** Drizzle wraps the driver's error ("Failed query: ..."), so the SQLite message is on `cause`. Walk the chain. */
export const isUniqueViolation = (error: unknown): boolean =>
  error instanceof Error && (/UNIQUE constraint failed/i.test(error.message) || isUniqueViolation(error.cause));

export const isoFromSeconds = (seconds: number) => new Date(seconds * 1000).toISOString();

/** `input` without its undefined fields: Drizzle's update().set() rejects an object with nothing to set. */
export const defined = <T extends object>(input: T): Partial<T> =>
  Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<T>;
