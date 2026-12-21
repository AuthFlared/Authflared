import { createApp } from "../app";
import { getMeRoute } from "../contract/me";

// requireAdmin has already verified the token and loaded the user.
export const meRoutes = createApp().openapi(getMeRoute, (c) => c.json(c.var.admin, 200));
