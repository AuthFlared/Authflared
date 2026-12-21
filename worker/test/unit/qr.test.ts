import { describe, expect, it } from "vitest";
import { qrSvg } from "../../src/lib/qr";
import { mfaEnrollPage } from "../../src/views/pages";
import { layout } from "../../src/views/layout";

// The decoded output of this renderer was checked with Apple's CoreImage QR detector for short, typical and 300+ character
// enrollment links (all decoded to the exact text). These tests keep the markup safe and the shape stable.
const URI =
  "otpauth://totp/Acme%20Corp:mia%40acme.co?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=Acme%20Corp&algorithm=SHA1&digits=6&period=30";

describe("qrSvg", () => {
  it("is a self-contained, accessible, black-on-white SVG with a quiet zone", () => {
    const svg = qrSvg(URI, "QR code to add this account")!;
    expect(svg.startsWith("<svg ")).toBe(true);
    expect(svg).toContain('role="img"');
    expect(svg).toContain('aria-label="QR code to add this account"');
    expect(svg).toContain('fill="#ffffff"'); // white background even in dark mode
    expect(svg).toContain('fill="#000000"');
    const box = /viewBox="0 0 (\d+) (\d+)"/.exec(svg)!;
    expect(box[1]).toBe(box[2]);
    expect(Number(box[1]) - 8).toBe(17 + 4 * Math.round((Number(box[1]) - 8 - 17) / 4)); // 4 modules of quiet zone each side, size = 17 + 4 * version
  });

  it("carries no script, no external reference and no style attribute (the page's policy forbids them)", () => {
    const svg = qrSvg(URI, "x")!;
    for (const forbidden of [
      "<script",
      "href=",
      "xlink",
      "<image",
      "<foreignObject",
      " style=",
      "http://",
      "https://",
      "on",
    ]) {
      if (forbidden === "http://") {
        expect(svg.replace('xmlns="http://www.w3.org/2000/svg"', "")).not.toContain(forbidden);
        continue;
      }
      if (forbidden === "on") {
        expect(svg).not.toMatch(/\son[a-z]+=/);
        continue;
      }
      expect(svg, forbidden).not.toContain(forbidden);
    }
  });

  it("escapes the label", () => {
    expect(qrSvg(URI, '"><script>alert(1)</script>')!).not.toContain("<script>");
  });

  it("is deterministic and depends on the text", () => {
    expect(qrSvg(URI, "x")).toBe(qrSvg(URI, "x"));
    expect(qrSvg(URI + "&x=1", "x")).not.toBe(qrSvg(URI, "x"));
  });

  it("makes a larger code for a longer link, and gives up (null) when the text cannot be encoded", () => {
    const size = (svg: string) => Number(/viewBox="0 0 (\d+)/.exec(svg)![1]);
    expect(size(qrSvg(URI + "a".repeat(150), "x")!)).toBeGreaterThan(size(qrSvg(URI, "x")!));
    expect(qrSvg("x".repeat(5000), "x")).toBeNull();
  });
});

describe("enrollment page", () => {
  const page = (qr: string | null) => {
    const p = mfaEnrollPage({ action: "/mfa", session: "tok", setupKey: "GEZD GNBV", otpauthUri: URI, qrSvg: qr });
    return layout({
      title: p.title,
      branding: { displayName: "Acme", logoUrl: null, accentColor: null },
      nonce: "n",
      content: p.content,
      css: p.css,
    });
  };

  it("shows the QR code first and keeps the setup key as the fallback", () => {
    const html = page(qrSvg(URI, "QR code")!);
    expect(html).toContain('<div class="qr"><svg');
    expect(html).toContain("Scan this QR code with the app.");
    expect(html).toContain("Can&#39;t scan? Enter this setup key instead");
    expect(html).toContain('id="setup-key">GEZD GNBV<');
    expect(html.indexOf('class="qr"')).toBeLessThan(html.indexOf('id="setup-key"'));
  });

  it("falls back to the setup key and link alone when no QR code could be made", () => {
    const html = page(null);
    expect(html).not.toContain('class="qr"');
    expect(html).toContain('id="setup-key">GEZD GNBV<');
    expect(html).toContain("open it in the app on this device");
  });
});
