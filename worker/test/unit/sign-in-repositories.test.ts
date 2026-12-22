import { describe, expect, it } from "vitest";
import { hashPassword } from "../../src/lib/password";
import { sha256Hex } from "../../src/lib/secret";
import { AuthorizationCodeRepository } from "../../src/repositories/authorization-codes";
import { ClientRepository } from "../../src/repositories/clients";
import { LoginSessionRepository } from "../../src/repositories/login-sessions";
import { RealmRepository } from "../../src/repositories/realms";
import { RefreshTokenRepository } from "../../src/repositories/refresh-tokens";
import { UserRepository } from "../../src/repositories/users";
import { createTestDb } from "../support/d1";

async function setup() {
  const db = createTestDb();
  const realms = new RealmRepository(db);
  const a = await realms.create({ name: "realm-a", displayName: "A" });
  const b = await realms.create({ name: "realm-b", displayName: "B" });
  const make = async (realmId: string, clientId: string, email: string) => {
    const client = (
      await new ClientRepository(db, realmId).create({
        clientId,
        name: clientId,
        redirectUris: ["https://a.co/cb"],
        grantTypes: ["authorization_code"],
        requirePkce: true,
      })
    ).client;
    const user = await new UserRepository(db, realmId).create({ email, status: "active" });
    return { client, user };
  };
  const one = await make(a.id, "app-a", "mia@acme.co");
  const two = await make(b.id, "app-b", "mia@acme.co");
  return { db, a, b, one, two };
}
const request = (clientRef: string) => ({
  clientRef,
  redirectUri: "https://a.co/cb",
  scope: "openid",
  state: "s",
  nonce: "n",
  codeChallenge: "c".repeat(43),
  codeChallengeMethod: "S256" as const,
  loginHint: null,
});

describe("LoginSessionRepository", () => {
  it("returns a token and stores only its hash", async () => {
    const { db, a, one } = await setup();
    const token = await new LoginSessionRepository(db, a.id).create(request(one.client.id));
    const row = await db.prepare("SELECT id FROM login_sessions").first<{ id: string }>();
    expect(row?.id).toBe(await sha256Hex(token));
    expect(row?.id).not.toContain(token);
  });

  it("finds a live session and round-trips its fields", async () => {
    const { db, a, one } = await setup();
    const sessions = new LoginSessionRepository(db, a.id);
    const token = await sessions.create(request(one.client.id));
    expect(await sessions.find(token)).toMatchObject({
      clientRef: one.client.id,
      redirectUri: "https://a.co/cb",
      scope: "openid",
      state: "s",
      nonce: "n",
      codeChallengeMethod: "S256",
    });
    expect(await sessions.find("not-a-token")).toBeNull();
  });

  it("expires after ten minutes and is removed by purge", async () => {
    const { db, a, one } = await setup();
    const sessions = new LoginSessionRepository(db, a.id);
    const token = await sessions.create(request(one.client.id), 1_000);
    expect(await sessions.find(token, 1_000 + 599)).not.toBeNull();
    expect(await sessions.find(token, 1_000 + 600)).toBeNull();
    await sessions.purgeExpired(1_000 + 600);
    expect((await db.prepare("SELECT COUNT(*) AS n FROM login_sessions").first<{ n: number }>())?.n).toBe(0);
  });

  it("is deleted by delete()", async () => {
    const { db, a, one } = await setup();
    const sessions = new LoginSessionRepository(db, a.id);
    const token = await sessions.create(request(one.client.id));
    await sessions.delete(token);
    expect(await sessions.find(token)).toBeNull();
  });

  it("cannot be read or deleted from another realm", async () => {
    const { db, a, b, one } = await setup();
    const token = await new LoginSessionRepository(db, a.id).create(request(one.client.id));
    const other = new LoginSessionRepository(db, b.id);
    expect(await other.find(token)).toBeNull();
    await other.delete(token);
    expect(await new LoginSessionRepository(db, a.id).find(token)).not.toBeNull();
  });

  it("cannot point at another realm's client", async () => {
    const { db, a, two } = await setup();
    await expect(new LoginSessionRepository(db, a.id).create(request(two.client.id))).rejects.toMatchObject({
      cause: { message: expect.stringMatching(/FOREIGN KEY/) },
    });
  });

  it("does not purge another realm's sessions", async () => {
    const { db, a, b, one } = await setup();
    const token = await new LoginSessionRepository(db, a.id).create(request(one.client.id), 1_000);
    await new LoginSessionRepository(db, b.id).purgeExpired(9_999_999_999);
    expect(await new LoginSessionRepository(db, a.id).find(token, 1_001)).not.toBeNull();
  });
});

describe("AuthorizationCodeRepository", () => {
  const input = (clientRef: string, userId: string) => ({
    clientRef,
    userId,
    redirectUri: "https://a.co/cb",
    scope: "openid",
    nonce: "n",
    codeChallenge: "c".repeat(43),
    codeChallengeMethod: "S256" as const,
  });

  it("issues a code stored only as a hash", async () => {
    const { db, a, one } = await setup();
    const code = await new AuthorizationCodeRepository(db, a.id).issue(input(one.client.id, one.user.id));
    expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const row = await db.prepare("SELECT id FROM authorization_codes").first<{ id: string }>();
    expect(row?.id).toBe(await sha256Hex(code));
  });

  it("can be redeemed exactly once", async () => {
    const { db, a, one } = await setup();
    const codes = new AuthorizationCodeRepository(db, a.id);
    const code = await codes.issue(input(one.client.id, one.user.id));
    expect(await codes.consume(code)).toMatchObject({
      clientRef: one.client.id,
      userId: one.user.id,
      redirectUri: "https://a.co/cb",
      scope: "openid",
      codeChallengeMethod: "S256",
    });
    expect(await codes.consume(code)).toBeNull();
  });

  it("is only good for sixty seconds", async () => {
    const { db, a, one } = await setup();
    const codes = new AuthorizationCodeRepository(db, a.id);
    const code = await codes.issue(input(one.client.id, one.user.id), 1_000);
    expect(await codes.consume(code, 1_000 + 60)).toBeNull();
    const fresh = await codes.issue(input(one.client.id, one.user.id), 1_000);
    expect(await codes.consume(fresh, 1_000 + 59)).not.toBeNull();
  });

  it("two simultaneous redemptions cannot both succeed", async () => {
    const { db, a, one } = await setup();
    const codes = new AuthorizationCodeRepository(db, a.id);
    const code = await codes.issue(input(one.client.id, one.user.id));
    const results = await Promise.all([codes.consume(code), codes.consume(code), codes.consume(code)]);
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it("cannot be redeemed from another realm", async () => {
    const { db, a, b, one } = await setup();
    const code = await new AuthorizationCodeRepository(db, a.id).issue(input(one.client.id, one.user.id));
    expect(await new AuthorizationCodeRepository(db, b.id).consume(code)).toBeNull();
    expect(await new AuthorizationCodeRepository(db, a.id).consume(code)).not.toBeNull();
  });

  it("cannot be issued for another realm's user or client", async () => {
    const { db, a, one, two } = await setup();
    const codes = new AuthorizationCodeRepository(db, a.id);
    await expect(codes.issue(input(one.client.id, two.user.id))).rejects.toMatchObject({
      cause: { message: expect.stringMatching(/FOREIGN KEY/) },
    });
    await expect(codes.issue(input(two.client.id, one.user.id))).rejects.toMatchObject({
      cause: { message: expect.stringMatching(/FOREIGN KEY/) },
    });
  });
});

describe("UserRepository sign-in methods", () => {
  it("never exposes the password hash on a User, only whether one is set", async () => {
    const { db, a, one } = await setup();
    const users = new UserRepository(db, a.id);
    expect((await users.get(one.user.id))?.hasPassword).toBe(false);
    await users.setPassword(one.user.id, await hashPassword("a long enough password"));
    const shown = JSON.stringify([
      await users.get(one.user.id),
      await users.list({ limit: 10, offset: 0 }),
      (await users.findForLogin("mia@acme.co"))?.user,
    ]);
    expect(shown).toContain('"hasPassword":true');
    expect(shown).not.toMatch(/pbkdf2|password_hash|passwordHash/);
  });

  it("returns the hash only from findForLogin, and only inside the realm", async () => {
    const { db, a, b, one } = await setup();
    await new UserRepository(db, a.id).setPassword(one.user.id, "stored-hash");
    expect((await new UserRepository(db, a.id).findForLogin("MIA@acme.co"))?.passwordHash).toBe("stored-hash");
    // Realm B has a user with the same email, but no password of its own.
    expect((await new UserRepository(db, b.id).findForLogin("mia@acme.co"))?.passwordHash).toBeNull();
    expect(await new UserRepository(db, b.id).setPassword(one.user.id, "hijack")).toBe(false);
  });

  it("locks after repeated failures, restarts the count when a lock expires, and clears on success", async () => {
    const { db, a, one } = await setup();
    const users = new UserRepository(db, a.id);
    const lock = async () => (await users.findForLogin("mia@acme.co"))!.lockedUntil;
    for (let n = 0; n < 4; n += 1) await users.reserveAttempt(one.user.id, 5, 900, 1_000);
    expect(await lock()).toBeNull();
    await users.reserveAttempt(one.user.id, 5, 900, 1_000);
    expect(await lock()).toBe(1_900);

    await users.reserveAttempt(one.user.id, 5, 900, 2_000); // the lock has expired: this is failure number one again
    expect(await lock()).toBeNull();
    for (let n = 0; n < 4; n += 1) await users.reserveAttempt(one.user.id, 5, 900, 2_000);
    expect(await lock()).toBe(2_900);

    await users.recordSuccessfulLogin(one.user.id, 3_000);
    expect(await lock()).toBeNull();
    expect((await users.get(one.user.id))?.lastActiveAt).toBe(new Date(3_000_000).toISOString());
  });

  it("gives an attempt back without forgetting earlier failures, and never goes below zero", async () => {
    const { db, a, b, one } = await setup();
    const users = new UserRepository(db, a.id);
    const state = () =>
      db
        .prepare("SELECT failed_login_count AS n, locked_until AS l FROM users WHERE id = ?")
        .bind(one.user.id)
        .first<{ n: number; l: number | null }>();
    for (let n = 0; n < 5; n += 1) expect(await users.reserveAttempt(one.user.id, 5, 900, 1_000)).toBe(true);
    expect(await users.reserveAttempt(one.user.id, 5, 900, 1_000)).toBe(false);
    await new UserRepository(db, b.id).releaseAttempt(one.user.id); // another realm changes nothing
    expect(await state()).toEqual({ n: 5, l: 1_900 });
    await users.releaseAttempt(one.user.id);
    expect(await state()).toEqual({ n: 4, l: null });
    for (let n = 0; n < 6; n += 1) await users.releaseAttempt(one.user.id);
    expect(await state()).toEqual({ n: 0, l: null });
  });

  it("setting a password clears a lockout", async () => {
    const { db, a, one } = await setup();
    const users = new UserRepository(db, a.id);
    for (let n = 0; n < 5; n += 1) await users.reserveAttempt(one.user.id, 5, 900, 1_000);
    expect((await users.findForLogin("mia@acme.co"))?.lockedUntil).not.toBeNull();
    await users.setPassword(one.user.id, "new-hash");
    expect((await users.findForLogin("mia@acme.co"))?.lockedUntil).toBeNull();
  });
});

describe("RefreshTokenRepository", () => {
  it.each(["a replay of the old token", "a sign-out"])(
    "never hands out a replacement when %s ends the sign-in before it is stored",
    async (cause) => {
      const { db, a, one } = await setup();
      const tokens = new RefreshTokenRepository(db, a.id);
      const input = { clientRef: one.client.id, userId: one.user.id, scope: "openid", familyId: "family-1" };
      const first = (await tokens.issue(input, 3600))!;
      expect(await tokens.redeem(first, one.client.id, true)).not.toBeNull();

      if (cause === "a sign-out") await tokens.revokeAllForUser(one.user.id);
      else expect(await tokens.redeem(first, one.client.id, true)).toBeNull();

      expect(await tokens.issue(input, 3600)).toBeNull();
      expect(await tokens.isFamilyActive("family-1")).toBe(false);
      // The person's next sign-in is a new family and is not affected.
      expect(await tokens.issue({ ...input, familyId: "family-2" }, 3600)).not.toBeNull();
    },
  );
});
