import { describe, expect, it } from "vitest";
import golden from "../fixtures/default-pages.json";
import { contentSecurityPolicy, layout } from "../../src/views/layout";
import { errorPage, invitePage, loginPage } from "../../src/views/pages";
import { FORCE_DARK_CSS, FORCE_LIGHT_CSS, SPLIT_CSS, STYLES } from "../../src/views/styles";
import { imageOrigins, safeHeroUrl, withClientBranding, type Branding } from "../../src/views/theme";

const REALM: Branding = { displayName: "Acme", logoUrl: null, accentColor: null };
const BRANDED_REALM: Branding = { displayName: "Acme", logoUrl: "https://example.com/logo.png", accentColor: "#336699" };
const login = () => loginPage({ action: "/realms/acme/login", session: "tok", clientName: "Dash", email: "a@b.co" });
const render = (branding: Branding, page = login()) => layout({ title: page.title, branding, nonce: "n0nce", content: page.content });

describe("a page with no client design is exactly what it was before", () => {
  // test/fixtures/default-pages.json was captured from the renderer BEFORE per-client designs existed.
  it("matches the recorded default pages byte for byte", () => {
    const g = golden as Record<string, string>;
    const at = (b: Branding, p: ReturnType<typeof login>) => layout({ title: p.title, branding: b, nonce: "n0nce", content: p.content });
    expect(at(REALM, login())).toBe(g["login-default"]);
    expect(at(BRANDED_REALM, loginPage({ action: "/realms/acme/login", session: "tok", clientName: "Dash", error: "Wrong password." }))).toBe(g["login-branded"]);
    expect(at(REALM, invitePage({ action: "/x", email: "a@b.co", minLength: 8 }))).toBe(g.invite);
    expect(at(REALM, errorPage({ title: "Oops", message: "No." }))).toBe(g.error);
  });

  it("is unchanged when the client design sets only defaults", () => {
    expect(render({ ...REALM, layout: "centered", mode: "auto" })).toBe(render(REALM));
    expect(withClientBranding(REALM, null)).toBe(REALM);
    expect(render(withClientBranding(REALM, {}))).toBe(render(REALM));
  });
});

describe("layouts", () => {
  it("renders the vertical split with the hero panel on the chosen side", () => {
    const left = render({ ...REALM, layout: "split-left", heroImageUrl: "https://cdn.example.com/hero.jpg", heroHeadline: "Welcome back", heroTagline: "Your cases, in one place" });
    expect(left).toContain('<body class="split split-left">');
    expect(left).toContain('<aside class="hero has-image">');
    expect(left).toContain('src="https://cdn.example.com/hero.jpg"');
    expect(left).toContain("Welcome back");
    expect(left).toContain("Your cases, in one place");
    expect(left).toContain(SPLIT_CSS.trim().slice(0, 40));
    expect(left.indexOf("<aside")).toBeLessThan(left.indexOf("<main"));   // split-left: hero is drawn first, so it comes first in the source
    const right = render({ ...REALM, layout: "split-right", heroHeadline: "Hi" });
    expect(right).toContain('<body class="split split-right">');
    expect(right.indexOf("<main")).toBeLessThan(right.indexOf("<aside"));  // split-right: the form is drawn first, so it comes first: source order = visual order
    expect(SPLIT_CSS).not.toMatch(/(^|[\s;{])order\s*:/);                           // no CSS re-ordering that would contradict the source order
  });

  it("keeps one <main> landmark and the form inside it, whatever the layout", () => {
    for (const layoutName of ["centered", "split-left", "split-right"] as const) {
      const page = render({ ...REALM, layout: layoutName });
      expect(page.match(/<main/g)).toHaveLength(1);
      expect(page.indexOf("<main")).toBeLessThan(page.indexOf("<form"));
      expect(page.indexOf("<form")).toBeLessThan(page.indexOf("</main>"));
    }
  });

  it("shows a plain accent panel, without repeating the realm name, when a split has no image and no text", () => {
    const page = render({ ...REALM, layout: "split-left" });
    expect(page).toContain('<aside class="hero">');
    expect(page).not.toContain("hero-headline\">");
    expect(page).not.toContain('<img class="hero-img"');
  });

  it("does not let the split page inherit the base page's centering (the panels fill the viewport)", () => {
    expect(SPLIT_CSS).toMatch(/body\.split\s*\{[^}]*place-items:\s*normal/);
    expect(SPLIT_CSS).toMatch(/\.split-wrap\s*\{[^}]*width:\s*100%/);
  });
});

describe("light and dark", () => {
  it("forces a palette, and the accent color still wins over it", () => {
    const dark = render({ ...REALM, mode: "dark", accentColor: "#336699" });
    expect(dark).toContain(FORCE_DARK_CSS.trim().slice(0, 30));
    expect(dark.indexOf(FORCE_DARK_CSS.trim())).toBeLessThan(dark.indexOf("--accent:#336699;"));
    const light = render({ ...REALM, mode: "light", accentColor: "#336699" });
    expect(light).toContain(FORCE_LIGHT_CSS.trim().slice(0, 30));
    expect(light.indexOf(FORCE_LIGHT_CSS.trim())).toBeLessThan(light.indexOf("--accent:#336699;"));
    expect(render({ ...REALM, mode: "auto" })).not.toContain("color-scheme: dark;");
  });

  it("uses exactly the colors of the default stylesheet (the forced palettes repeat them)", () => {
    const darkBlock = STYLES.slice(STYLES.indexOf("@media (prefers-color-scheme: dark)"), STYLES.indexOf("* { box-sizing"));
    const rootBlock = STYLES.slice(STYLES.indexOf(":root {"), STYLES.indexOf("@media (prefers-color-scheme: dark)"));
    const pairs = (css: string) => [...css.matchAll(/(--[a-z-]+):\s*(#[0-9a-f]{6})/g)].map((m) => `${m[1]}:${m[2]}`);
    for (const pair of pairs(FORCE_DARK_CSS)) expect(pairs(darkBlock), `dark ${pair}`).toContain(pair);
    for (const pair of pairs(FORCE_LIGHT_CSS)) expect(pairs(rootBlock), `light ${pair}`).toContain(pair);
    expect(pairs(FORCE_DARK_CSS).length).toBeGreaterThanOrEqual(10);
    expect(pairs(FORCE_LIGHT_CSS).length).toBeGreaterThanOrEqual(10);
  });
});

describe("hostile values never reach the page", () => {
  it("escapes the headline and tagline", () => {
    const page = render({ ...REALM, layout: "split-left", heroHeadline: '</style><script>alert(1)</script>', heroTagline: '"><img src=x onerror=alert(1)>' });
    expect(page).not.toContain("<script>alert(1)");
    expect(page).not.toContain("<img src=x");
    expect(page).toContain("&lt;/style&gt;&lt;script&gt;");
  });

  it("drops any hero image that is not https", () => {
    for (const bad of ["javascript:alert(1)", "http://cdn.example.com/a.png", "data:image/png;base64,AAAA", "file:///etc/passwd", "//cdn.example.com/a.png", "not a url", ""]) {
      expect(safeHeroUrl(bad), bad).toBeNull();
      expect(render({ ...REALM, layout: "split-left", heroImageUrl: bad })).not.toContain('<img class="hero-img"');
    }
    expect(safeHeroUrl("https://cdn.example.com/a.png")).toBe("https://cdn.example.com/a.png");
    expect(safeHeroUrl(`https://cdn.example.com/${"a".repeat(2100)}`)).toBeNull();
  });

  it("cannot break out of the src attribute", () => {
    const page = render({ ...REALM, layout: "split-left", heroImageUrl: 'https://cdn.example.com/a.png" onerror="alert(1)' });
    expect(page).not.toContain('onerror="alert(1)"');
  });
});

describe("withClientBranding", () => {
  it("lays the client's design over the realm's field by field", () => {
    const merged = withClientBranding(BRANDED_REALM, { layout: "split-right", accentColor: "#aa0000" });
    expect(merged).toMatchObject({ displayName: "Acme", logoUrl: "https://example.com/logo.png", accentColor: "#aa0000", layout: "split-right" });
    expect(withClientBranding(BRANDED_REALM, { logoUrl: "https://example.com/other.png" }).logoUrl).toBe("https://example.com/other.png");
  });
});

describe("the image policy allows only the hosts of the images on the page", () => {
  it("lists the hero and logo origins, and never a wildcard", () => {
    const branding = { ...BRANDED_REALM, logoUrl: "https://logos.example.com/a.png", heroImageUrl: "https://cdn.example.com/hero.jpg" };
    expect(imageOrigins({ ...REALM, ...branding })).toEqual(["https://logos.example.com", "https://cdn.example.com"]);
    const csp = contentSecurityPolicy("n", [], imageOrigins({ ...REALM, ...branding }));
    expect(csp).toContain("img-src 'self' data: https://logos.example.com https://cdn.example.com;");
    expect(csp).not.toMatch(/img-src[^;]*\shttps:(\s|;)/);
  });

  it("adds nothing for an inline logo, a rejected URL, or a page without images", () => {
    expect(imageOrigins({ ...REALM, logoUrl: "data:image/png;base64,AAAA" })).toEqual([]);
    expect(imageOrigins({ ...REALM, heroImageUrl: "javascript:alert(1)", logoUrl: "http://insecure.example.com/a.png" })).toEqual([]);
    expect(contentSecurityPolicy("n", [], [])).toContain("img-src 'self' data:;");
  });
});
