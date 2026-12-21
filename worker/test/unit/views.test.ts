import { describe, expect, it } from "vitest";
import { contentSecurityPolicy, layout, SUBMIT_ONCE_JS, SUBMIT_ONCE_SHA256 } from "../../src/views/layout";
import { escapeHtml, html, raw } from "../../src/views/html";
import { errorPage, loginPage, NO_BRANDING } from "../../src/views/pages";
import { accentCss, luminance, readableOn, safeLogoUrl } from "../../src/views/theme";

const BRANDING = { displayName: "Acme", logoUrl: null, accentColor: null };
const page = (content: ReturnType<typeof loginPage>) => layout({ title: content.title, branding: BRANDING, nonce: "n0nce", content: content.content });

describe("html templates", () => {
  it("escapes everything interpolated", () => {
    expect(html`<p>${'<script>alert("x")</script>'}</p>`.value).toBe("<p>&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;</p>");
    expect(escapeHtml(`a&b<c>"d"'e'`)).toBe("a&amp;b&lt;c&gt;&quot;d&quot;&#39;e&#39;");
  });

  it("does not escape nested templates or raw markup twice, and drops empty values", () => {
    const inner = html`<b>${"a&b"}</b>`;
    expect(html`<p>${inner}${raw("<i>ok</i>")}${false}${null}${undefined}</p>`.value).toBe("<p><b>a&amp;b</b><i>ok</i></p>");
    expect(html`<ul>${["a", "<b>"].map((item) => html`<li>${item}</li>`)}</ul>`.value).toBe("<ul><li>a</li><li>&lt;b&gt;</li></ul>");
  });

  it("cannot be broken out of an attribute", () => {
    expect(html`<input value="${'" onfocus="alert(1)'}" />`.value).not.toContain('onfocus="alert(1)"');
  });
});

describe("theme", () => {
  it("picks readable text for any accent color", () => {
    expect(readableOn("#000000")).toBe("#ffffff");
    expect(readableOn("#ffffff")).toBe("#111111");
    expect(readableOn("#336699")).toBe("#ffffff");
    expect(readableOn("#ffd54f")).toBe("#111111");
    expect(luminance("#000000")).toBeCloseTo(0);
    expect(luminance("#ffffff")).toBeCloseTo(1);
  });

  it("emits CSS only for a valid #rrggbb color", () => {
    expect(accentCss("#336699")).toBe("--accent:#336699;--on-accent:#ffffff;");
    for (const bad of [null, "", "red", "#fff", "#33669", "#336699;} body{display:none", "url(javascript:alert(1))"]) expect(accentCss(bad)).toBe("");
  });

  it("allows https and inline image logos, and nothing else", () => {
    expect(safeLogoUrl("https://cdn.acme.co/logo.png")).toBe("https://cdn.acme.co/logo.png");
    expect(safeLogoUrl("data:image/png;base64,iVBORw0KGgo=")).toBe("data:image/png;base64,iVBORw0KGgo=");
    for (const bad of [null, "", "http://acme.co/logo.png", "javascript:alert(1)", "data:text/html;base64,PHNjcmlwdD4=", "data:image/svg+xml,<svg onload=alert(1)>", "file:///etc/passwd", "not a url"]) expect(safeLogoUrl(bad)).toBeNull();
  });
});

describe("layout", () => {
  const login = loginPage({ action: "/realms/acme/oauth/login", session: "tok", clientName: "Acme web" });

  it("renders the sign-in form with branding and a shared shell", () => {
    const out = page(login);
    expect(out).toContain("<!doctype html>");
    expect(out).toContain('<form method="post" action="/realms/acme/oauth/login">');
    expect(out).toContain('name="session" value="tok"');
    expect(out).toContain('autocomplete="current-password"');
    expect(out).toContain("continue to <strong>Acme web</strong>");
    expect(out).toContain("Secured by Authflared");
    expect(out).toContain('<style nonce="n0nce">');
    // One script only: the submit-once guard, allowed by hash and carrying no nonce.
    expect(out.match(/<script/gi)).toHaveLength(1);
    expect(out).toContain(`<script>${SUBMIT_ONCE_JS}</script>`);
  });

  describe("logos", () => {
    const withLogo = (logoUrl: string | null) => layout({ title: "t", branding: { ...BRANDING, logoUrl }, nonce: "n", content: login.content });

    it("shows the Authflared mark next to the realm's name when the realm has no logo of its own", () => {
      const out = page(login);
      expect(out).toContain('<img class="brand-mark" src="/assets/authflared-mark.png"');
      expect(out).toContain('<span class="brand-name">Acme</span>');
      expect(out).not.toContain('class="brand-logo"');
      // The mark is already at the top, so the footer is just text.
      expect(out).not.toContain('class="footer-mark"');
    });

    it("shows the realm's own logo first, and moves the Authflared mark into the footer", () => {
      const out = withLogo("https://cdn.acme.co/l.png");
      expect(out).toContain('<img class="brand-logo" src="https://cdn.acme.co/l.png"');
      expect(out).not.toContain('class="brand-mark"');
      expect(out).toMatch(/<p class="footer"><img class="footer-mark" src="\/assets\/authflared-mark.png"[^>]*><span>Secured by Authflared<\/span><\/p>/);
    });

    it("falls back to the Authflared mark when the stored logo is not safe to show", () => {
      for (const bad of ["javascript:alert(1)", "http://acme.co/l.png", "data:text/html;base64,PHNjcmlwdD4="]) {
        const out = withLogo(bad);
        expect(out).not.toContain(bad);
        expect(out).toContain('class="brand-mark"');
      }
    });

    it("gives pages with no realm the Authflared mark and name", () => {
      const out = layout({ title: "t", branding: NO_BRANDING, nonce: "n", content: errorPage({ title: "Page not found", message: "x" }).content });
      expect(out).toContain('src="/assets/authflared-mark.png"');
      expect(out).toContain('<span class="brand-name">Authflared</span>');
    });

    it("keeps the images decorative, with empty alt text, because the name sits beside them", () => {
      for (const out of [page(login), withLogo("https://cdn.acme.co/l.png")]) {
        for (const tag of out.match(/<img [^>]*>/g) ?? []) expect(tag).toContain('alt=""');
      }
    });

    it("only loads images the page's Content-Security-Policy allows", () => {
      expect(contentSecurityPolicy("n")).toContain("img-src 'self' data:;");
    });
  });

  it("applies the accent color", () => {
    expect(layout({ title: "t", branding: { ...BRANDING, accentColor: "#336699" }, nonce: "n", content: login.content })).toContain(":root{--accent:#336699;--on-accent:#ffffff;}");
  });

  it("escapes hostile realm, client, email, and error text", () => {
    const hostile = '<img src=x onerror=alert(1)>';
    const out = layout({ title: hostile, branding: { ...BRANDING, displayName: hostile }, nonce: "n", content: loginPage({ action: "/x", session: '"><script>1</script>', clientName: hostile, email: hostile, error: hostile }).content });
    expect(out).not.toContain("<img src=x");
    expect(out).not.toContain("<script>1</script>");
    expect(out).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });

  it("marks the error as an alert and keeps the email the person typed", () => {
    const out = page(loginPage({ action: "/x", session: "t", clientName: "App", email: "mia@acme.co", error: "Invalid email or password." }));
    expect(out).toContain('role="alert"');
    expect(out).toContain('value="mia@acme.co"');
  });

  it("renders an error page that has no form", () => {
    const out = page(errorPage({ title: "Unknown application", message: "Nope." }));
    expect(out).toContain("<h1>Unknown application</h1>");
    expect(out).not.toContain("<form");
  });

  it("builds a strict CSP: one hashed script, one nonce'd style, no framing, and the client's origin as a form target", () => {
    const csp = contentSecurityPolicy("abc", ["https://app.acme.co"]);
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("style-src 'nonce-abc'");
    expect(csp).toContain("form-action 'self' https://app.acme.co");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toMatch(/unsafe-inline|unsafe-eval/);
    // The hash only: no nonce (Cloudflare copies it onto injected scripts) and no hosts.
    expect(csp.match(/script-src [^;]*/)![0]).toBe(`script-src 'sha256-${SUBMIT_ONCE_SHA256}'`);
  });

  it("pins the submit-once script to its CSP hash", async () => {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(SUBMIT_ONCE_JS));
    expect(btoa(String.fromCharCode(...new Uint8Array(digest)))).toBe(SUBMIT_ONCE_SHA256);
  });
});
