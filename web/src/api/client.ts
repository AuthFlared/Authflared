import createClient from "openapi-fetch";
import { getAccessToken, refreshSession, startSignIn } from "@/features/auth/auth";
import type { paths } from "./schema";

// Typed API client. Every path, parameter, and response type comes from the Worker's
// published OpenAPI document (api/openapi.json) via `npm run api`; never hand-write them.
export const api = createClient<paths>({
  baseUrl: window.location.origin,
  // Resolve fetch per call so tests and polyfills can replace globalThis.fetch.
  // Sends the admin's access token. A 401 means it was revoked or lapsed early: refresh once and retry, else sign in again.
  fetch: async (request) => {
    const retry = request.clone();
    const token = await getAccessToken();
    if (token) request.headers.set("authorization", `Bearer ${token}`);
    const response = await globalThis.fetch(request);
    if (response.status !== 401 || !token) return response;
    if (await refreshSession()) {
      retry.headers.set("authorization", `Bearer ${await getAccessToken()}`);
      return globalThis.fetch(retry);
    }
    await startSignIn();
    return response;
  },
});
