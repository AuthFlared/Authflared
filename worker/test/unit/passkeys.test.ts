import { describe, expect, it } from "vitest";
import {
  claimedPasskey,
  creationOptions,
  requestOptions,
  verifyCreation,
  verifyRequest,
  type StoredPasskey,
} from "../../src/lib/passkeys";
import { LoginSessionRepository } from "../../src/repositories/login-sessions";
import { MAX_PASSKEYS_PER_USER, PasskeyRepository } from "../../src/repositories/passkeys";
import { createAuthenticator } from "../support/authenticator";
import { createTestDb } from "../support/d1";

const ORIGIN = "https://auth.example.com";
const USER = { id: "11111111-1111-4111-8111-111111111111", email: "mia@example.com" };

const REQUEST = {
  clientRef: "c",
  redirectUri: "https://app.example.com/cb",
  scope: "openid",
  state: null,
  nonce: null,
  codeChallenge: null,
  codeChallengeMethod: null,
  loginHint: null,
};

async function enrolled() {
  const device = await createAuthenticator(ORIGIN, USER.id);
  const { challenge } = await creationOptions(ORIGIN, "Acme", USER, []);
  const passkey = await verifyCreation(ORIGIN, challenge, await device.create(challenge));
  return { device, passkey: passkey! };
}

describe("creating a passkey", () => {
  it("accepts a real answer and keeps only public data", async () => {
    const { device, passkey } = await enrolled();
    expect(passkey).toMatchObject({ credentialId: device.id, counter: 0, transports: ["internal"], synced: true });
  });

  it("asks for a passkey that checks the person, and names the ones they have", async () => {
    const options = await creationOptions(ORIGIN, "Acme", USER, [{ credentialId: "abcd", transports: ["usb"] }]);
    expect(options.rp).toEqual({ id: "auth.example.com", name: "Acme" });
    expect(options.authenticatorSelection).toMatchObject({ residentKey: "required", userVerification: "required" });
    expect(options.excludeCredentials).toMatchObject([{ id: "abcd" }]);
  });

  it.each([
    ["another site", { origin: "https://auth.example.com.evil.example" }],
    ["another host", { rpId: "evil.example" }],
    ["a person who was not checked", { verified: false }],
  ])("refuses %s", async (_, answer) => {
    const device = await createAuthenticator(ORIGIN, USER.id);
    const { challenge } = await creationOptions(ORIGIN, "Acme", USER, []);
    expect(await verifyCreation(ORIGIN, challenge, await device.create(challenge, answer))).toBeNull();
  });

  it("refuses another challenge, and junk", async () => {
    const device = await createAuthenticator(ORIGIN, USER.id);
    expect(await verifyCreation(ORIGIN, "b3RoZXI", await device.create("Y2hhbGxlbmdl"))).toBeNull();
    for (const junk of [null, {}, "text", { id: "x", rawId: "x", type: "public-key", response: {} }])
      expect(await verifyCreation(ORIGIN, "Y2hhbGxlbmdl", junk)).toBeNull();
  });
});

describe("signing in with a passkey", () => {
  it("accepts the passkey's own signature", async () => {
    const { device, passkey } = await enrolled();
    const { challenge, allowCredentials } = await requestOptions(ORIGIN);
    expect(allowCredentials ?? []).toEqual([]);
    const answer = await device.sign(challenge, { counter: 3 });
    expect(claimedPasskey(answer)).toEqual({ credentialId: device.id, userId: USER.id });
    expect(await verifyRequest(ORIGIN, challenge, answer, passkey)).toEqual({ counter: 3 });
  });

  it.each([
    ["another site", { origin: "https://evil.example" }],
    ["another host", { rpId: "evil.example" }],
    ["a person who was not checked", { verified: false }],
  ])("refuses %s", async (_, answer) => {
    const { device, passkey } = await enrolled();
    const { challenge } = await requestOptions(ORIGIN);
    expect(await verifyRequest(ORIGIN, challenge, await device.sign(challenge, answer), passkey)).toBeNull();
  });

  it("refuses another passkey's signature, another challenge, and a counter that went back", async () => {
    const { device, passkey } = await enrolled();
    const { challenge } = await requestOptions(ORIGIN);
    const forged = { ...(await (await enrolled()).device.sign(challenge)), id: device.id, rawId: device.id };
    expect(await verifyRequest(ORIGIN, challenge, forged, passkey)).toBeNull();
    expect(await verifyRequest(ORIGIN, "b3RoZXI", await device.sign(challenge), passkey)).toBeNull();
    const used: StoredPasskey = { ...passkey, counter: 5 };
    expect(await verifyRequest(ORIGIN, challenge, await device.sign(challenge, { counter: 5 }), used)).toBeNull();
  });

  it("reads no passkey from junk", () => {
    for (const junk of [null, "x", {}, { id: "a" }, { id: 1, response: { userHandle: "YQ" } }])
      expect(claimedPasskey(junk)).toBeNull();
  });
});

describe("stored passkeys", () => {
  async function store() {
    const db = createTestDb();
    for (const realm of ["r1", "r2"]) {
      await db
        .prepare("INSERT INTO realms (id, name, display_name) VALUES (?, ?, ?)")
        .bind(realm, `realm-${realm}`, realm)
        .run();
      await db
        .prepare("INSERT INTO users (id, realm_id, email, display_name) VALUES (?, ?, ?, 'Mia')")
        .bind(`u-${realm}`, realm, USER.email)
        .run();
    }
    const key = (credentialId: string) => ({
      credentialId,
      publicKey: "cHVi",
      counter: 0,
      transports: [],
      synced: false,
    });
    return { db, key, mine: new PasskeyRepository(db, "r1"), other: new PasskeyRepository(db, "r2") };
  }

  it("stay in their realm", async () => {
    const { key, mine, other } = await store();
    expect(await mine.add("u-r1", key("one"))).toBe(true);
    const { id } = (await mine.find("one"))!;
    expect(await other.find("one")).toBeNull();
    expect(await other.recordUse(id, 1)).toBe(false);
    expect(await other.remove("u-r1", id)).toBe(false);
    expect(await mine.remove("u-r1", id)).toBe(true);
    expect(await mine.listFor("u-r1")).toEqual([]);
  });

  it("are enrolled once, up to a limit", async () => {
    const { key, mine } = await store();
    for (let n = 0; n < MAX_PASSKEYS_PER_USER; n++) expect(await mine.add("u-r1", key(`key-${n}`))).toBe(true);
    expect(await mine.add("u-r1", key("one-more"))).toBe(false);
    await mine.removeAll("u-r1");
    expect(await mine.add("u-r1", key("again"))).toBe(true);
    expect(await mine.add("u-r1", key("again"))).toBe(false);
  });

  it("only move their counter forward, except those that have none", async () => {
    const { key, mine } = await store();
    await mine.add("u-r1", key("one"));
    const { id } = (await mine.find("one"))!;
    expect(await mine.recordUse(id, 0)).toBe(true);
    const both = await Promise.all([mine.recordUse(id, 4), mine.recordUse(id, 4)]);
    expect(both.filter(Boolean)).toHaveLength(1);
    expect(await mine.recordUse(id, 0)).toBe(false);
  });

  it("answer a challenge once, before the sign-in expires", async () => {
    const { db } = await store();
    await db
      .prepare(
        "INSERT INTO clients (id, realm_id, client_id, name, client_type, redirect_uris) VALUES ('c', 'r1', 'app', 'App', 'public', '[]')",
      )
      .run();
    const sessions = new LoginSessionRepository(db, "r1");
    const token = await sessions.create(REQUEST);
    expect(await sessions.consumePasskeyChallenge(token)).toBeNull();
    expect(await sessions.setPasskeyChallenge(token, "first")).toBe(true);
    await sessions.setPasskeyChallenge(token, "second");
    const both = await Promise.all([sessions.consumePasskeyChallenge(token), sessions.consumePasskeyChallenge(token)]);
    expect(both.filter((challenge) => challenge === "second")).toHaveLength(1);
    await sessions.setPasskeyChallenge(token, "third");
    expect(await sessions.consumePasskeyChallenge(token, Math.floor(Date.now() / 1000) + 86_400)).toBeNull();
    expect(await new LoginSessionRepository(db, "r2").consumePasskeyChallenge(token)).toBeNull();
  });
});
