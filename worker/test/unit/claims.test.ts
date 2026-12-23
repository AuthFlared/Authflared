import { describe, expect, it } from "vitest";
import { claimsAbout, claimsOfScope, USER_CLAIMS } from "../../src/lib/claims";
import type { User } from "../../src/schemas/user";

const user = (attributes: Record<string, unknown>) =>
  ({
    id: "u1",
    email: "mia@acme.co",
    emailVerified: true,
    displayName: "Mia Chen",
    updatedAt: "2026-12-01T00:00:00.000Z",
    attributes,
  }) as User;

describe("claimsAbout", () => {
  it("reads the standard claims from attributes, each only with its own scope", () => {
    const mia = user({
      given_name: "Mia",
      picture: "https://acme.co/mia.png",
      phone_number: "+15550100",
      address: { country: "AE", secret: "x" },
      department: "Sales",
    });
    expect(claimsAbout(mia, claimsOfScope("openid profile"))).toEqual({
      name: "Mia Chen",
      given_name: "Mia",
      picture: "https://acme.co/mia.png",
      updated_at: 1796083200,
    });
    expect(claimsAbout(mia, claimsOfScope("phone"))).toEqual({
      phone_number: "+15550100",
      phone_number_verified: false,
    });
    expect(claimsAbout(mia, claimsOfScope("address"))).toEqual({ address: { country: "AE" } });
    expect(claimsAbout(mia, claimsOfScope("openid read"))).toEqual({});
  });

  it("never lets an attribute replace a fact Authflared keeps itself, or one of the wrong type through", () => {
    const odd = user({
      email: "boss@acme.co",
      email_verified: "yes",
      name: "Boss",
      sub: "someone-else",
      updated_at: "x",
      picture: "javascript:alert(1)",
      locale: 7,
      phone_number: 5,
      address: "somewhere",
    });
    expect(claimsAbout(odd, [...USER_CLAIMS, "sub"])).toEqual({
      name: "Mia Chen",
      email: "mia@acme.co",
      email_verified: true,
      updated_at: 1796083200,
    });
  });
});
