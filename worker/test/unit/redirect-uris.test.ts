import { describe, expect, it } from "vitest";
import {
  clientRuleIssues,
  isPrivateSchemeRedirectUri,
  isValidRedirectUri,
  isWebRedirectUri,
} from "../../src/domain/client-rules";

const APP = "com.example.nursery:/oauth-callback";

describe("redirect URIs", () => {
  it("keeps accepting web redirects exactly as before", () => {
    for (const ok of ["https://app.acme.co/callback", "http://localhost:3000/cb", "http://127.0.0.1:8787/cb"])
      expect(isWebRedirectUri(ok), ok).toBe(true);
    for (const bad of [
      "http://acme.co/cb",
      "https://acme.co/cb#frag",
      "https://*.acme.co/cb",
      "ftp://acme.co/cb",
      "nope",
    ])
      expect(isWebRedirectUri(bad), bad).toBe(false);
  });

  it("accepts an app link with any reverse-domain scheme", () => {
    for (const ok of [
      APP,
      "com.example.crm-eu:/cb",
      "com.example.app.stage:/auth/done",
      "com.example.nursery:/cb?x=1",
      "com.other.app:/callback",
      "in.acme.crm:/callback",
    ]) {
      expect(isPrivateSchemeRedirectUri(ok), ok).toBe(true);
      expect(isValidRedirectUri(ok), ok).toBe(true);
    }
  });

  it("refuses everything else that looks like an app link", () => {
    const bad = [
      "myapp:/callback",
      "com:/cb",
      "com.:/cb",
      "com.example.:/cb",
      "COM.EXAMPLE.APP:/cb",
      "com.example.nursery://host/cb",
      "com.example.nursery:cb",
      "com.example.nursery:",
      "com.example.nursery:/",
      "com.example.nursery:/cb#frag",
      "com.example.nursery:/*",
      "com.example.nursery:/a\\b",
      "javascript:alert(1)",
      "javascript.evil:/cb",
      "vbscript.evil:/cb",
      "data:text/html,x",
      "file:///etc/passwd",
      "com.example.nursery:/cb space",
    ];
    for (const value of bad) expect(isValidRedirectUri(value), value).toBe(false);
  });

  it("lets only public clients register an app link", () => {
    const base = {
      redirectUris: [APP],
      grantTypes: ["authorization_code", "refresh_token"] as (
        "authorization_code" | "refresh_token" | "client_credentials"
      )[],
      requirePkce: true,
    };
    expect(clientRuleIssues({ ...base, type: "public" })).toEqual([]);
    const confidential = clientRuleIssues({ ...base, type: "confidential" });
    expect(confidential).toHaveLength(1);
    expect(confidential[0].message).toMatch(/public client/);
    // a web client is unaffected
    expect(clientRuleIssues({ ...base, redirectUris: ["https://app.acme.co/cb"], type: "confidential" })).toEqual([]);
  });
});
