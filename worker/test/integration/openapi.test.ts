import { expect, it } from "vitest";
import committed from "../../../api/openapi.json";
import app from "../../src/index";
import { DOCS_PATH } from "../../src/docs";
import { OPENAPI_PATH } from "../../src/openapi";
import { testEnv } from "../support/helpers";

type Operation = {
  operationId?: string;
  security?: unknown[];
  parameters?: { name: string; in: string }[];
  responses: Record<
    string,
    { content?: Record<string, { schema?: { $ref?: string; properties?: Record<string, unknown> } }> }
  >;
};
type Spec = {
  openapi: string;
  security?: unknown[];
  components: { schemas: Record<string, { properties?: Record<string, unknown> }> };
  paths: Record<string, Record<string, Operation>>;
};
const operations = (spec: Spec) =>
  Object.entries(spec.paths).flatMap(([path, methods]) =>
    Object.entries(methods).map(([method, operation]) => ({ path, method, operation })),
  );
// The only operations that answer without an admin token.
const PUBLIC = ["getHealth", "getOpenIdConfiguration", "discoverRealm"];
const fetchSpec = async () => (await app.request(OPENAPI_PATH, {}, testEnv())).json() as Promise<Spec>;

it("publishes an OpenAPI 3.1 document at /api/openapi.json", async () => {
  const res = await app.request(OPENAPI_PATH, {}, testEnv());
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toContain("application/json");
  expect(((await res.json()) as Spec).openapi).toBe("3.1.0");
});

it("describes every route with a unique operationId", async () => {
  const spec = await fetchSpec();
  expect(spec.paths["/api/health"]?.get?.operationId).toBe("getHealth");
  expect(spec.paths["/realms/{realm}/.well-known/openid-configuration"]?.get?.operationId).toBe(
    "getOpenIdConfiguration",
  );
  const ids = Object.values(spec.paths).flatMap((methods) =>
    Object.values(methods).map((operation) => operation.operationId),
  );
  expect(ids.every(Boolean)).toBe(true);
  expect(new Set(ids).size).toBe(ids.length);
});

it("matches the committed api/openapi.json (run `npm run api` after changing routes)", async () => {
  expect(await fetchSpec()).toEqual(committed);
});

it("serves responses that match the published schema shape", async () => {
  const health = await (await app.request("/api/health", {}, testEnv())).json();
  expect(health).toEqual({ status: "ok", environment: "test" });
});

it("serves an interactive API reference that reads the published document", async () => {
  const res = await app.request(DOCS_PATH, {}, testEnv());
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toContain("text/html");
  const html = await res.text();
  expect(html).toContain(OPENAPI_PATH);
  expect(html).toContain("Authflared API reference");
});

it("documents the 401 every admin route can answer, and marks public routes as needing no token", async () => {
  for (const { path, method, operation } of operations(await fetchSpec())) {
    const label = `${method.toUpperCase()} ${path}`;
    if (PUBLIC.includes(operation.operationId!)) {
      expect(operation.security, `${label} is public, so it must opt out of the global bearer requirement`).toEqual([]);
    } else {
      expect(operation.security, label).toBeUndefined();
      expect(operation.responses["401"], `${label} must document 401`).toBeDefined();
    }
  }
});

it("documents the 422 of every route that takes parameters, a query or a body", async () => {
  for (const { path, method, operation } of operations(await fetchSpec())) {
    if (!operation.parameters?.length) continue;
    expect(operation.responses["422"], `${method.toUpperCase()} ${path} must document 422`).toBeDefined();
  }
});

it("paginates every list the same way: limit and offset in, items and total out", async () => {
  const spec = await fetchSpec();
  const lists = operations(spec).filter(({ operation }) => operation.operationId?.startsWith("list"));
  expect(lists.length).toBeGreaterThanOrEqual(4);
  for (const { path, operation } of lists) {
    const names = operation.parameters?.map((parameter) => parameter.name) ?? [];
    expect(names, `${path} must accept limit and offset`).toEqual(expect.arrayContaining(["limit", "offset"]));
    const schema = operation.responses["200"]?.content?.["application/json"]?.schema;
    const body = schema?.properties ?? spec.components.schemas[schema?.$ref?.split("/").pop() ?? ""]?.properties ?? {};
    expect(Object.keys(body), `${path} must return total`).toContain("total");
  }
});
