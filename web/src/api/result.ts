// The API reports problems as { error: { code, message, issues? } }. These helpers turn any failure
// (an error response or a network error) into one shape that forms can show next to the right field.
export type ApiFailure = { ok: false; message: string; fields: Record<string, string> };
export type ApiResult<T> = { ok: true; value: T } | ApiFailure;

type ErrorBody = { error?: { code?: string; message?: string; issues?: { path: string; message: string }[] } };

export function failure(error: unknown): ApiFailure {
  const body = (error ?? {}) as ErrorBody;
  const fields: Record<string, string> = {};
  for (const issue of body.error?.issues ?? []) fields[issue.path || "_"] ??= issue.message;
  return { ok: false, message: body.error?.message ?? "Something went wrong. Try again.", fields };
}

export const unreachable = (): ApiFailure => ({
  ok: false,
  message: "Could not reach the API. Check your connection and try again.",
  fields: {},
});

/** Runs an API call and normalises success, error responses, and thrown network errors. */
export async function call<T>(request: () => Promise<{ data?: T; error?: unknown }>): Promise<ApiResult<T>> {
  try {
    const { data, error } = await request();
    return data !== undefined ? { ok: true, value: data } : failure(error);
  } catch {
    return unreachable();
  }
}
