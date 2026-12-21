// Writes the OpenAPI document the Worker publishes at /api/openapi.json to api/openapi.json.
// The admin UI generates its typed client from that file (see `npm run api`).
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import app from "../worker/src/index";
import { OPENAPI_PATH } from "../worker/src/openapi";

const out = resolve(dirname(fileURLToPath(import.meta.url)), "../api/openapi.json");
// The spec route never touches a binding, so an empty environment is enough.
const response = await app.request(OPENAPI_PATH, {}, {} as never);
if (!response.ok) throw new Error(`GET ${OPENAPI_PATH} returned ${response.status}`);

mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, `${JSON.stringify(await response.json(), null, 2)}\n`);
console.log(`Wrote ${out}`);
