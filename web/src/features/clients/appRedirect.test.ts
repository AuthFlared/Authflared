import { describe, expect, it } from "vitest";
import { isPrivateSchemeRedirectUri } from "../../../../worker/src/domain/client-rules";
import { isAppRedirectUri } from "./ClientForm";

// The form's check must agree with the API's, which stays the authority.
const cases = [
  "com.example.app:/oauth/callback",
  "com.example.crm-eu:/cb",
  "com.example.app.stage:/auth/done",
  "com.example.nursery:/cb?x=1",
  "com.other.app:/callback",
  "com.example.:/cb",
  "com.example.nursery://host/cb",
  "com.example.nursery:cb",
  "com.example.nursery:/",
  "com.example.nursery:/cb#frag",
  "com.example.nursery:/*",
  "com.example.nursery:/a\\b",
  "javascript:/alert(1)",
  "https://app.acme.co/cb",
];

describe("app redirect URIs in the client form", () => {
  it.each(cases)("agrees with the API on %s", (uri) => {
    expect(isAppRedirectUri(uri)).toBe(isPrivateSchemeRedirectUri(uri));
  });
  it("accepts an iOS app redirect", () => {
    expect(isAppRedirectUri("com.example.app:/oauth/callback")).toBe(true);
  });
});
