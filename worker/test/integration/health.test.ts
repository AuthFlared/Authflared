import { expect, it } from "vitest";
import app from "../../src/index";
import { testEnv } from "../support/helpers";

it("GET /api/health returns ok", async () => {
  const res = await app.request("/api/health", {}, testEnv());
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ status: "ok", environment: "test" });
});
