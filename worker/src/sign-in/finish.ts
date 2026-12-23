import type { Context } from "hono";
import type { AppEnv } from "../app";
import { issuerOf } from "../lib/issuer";
import { getSsoToken, setSsoCookie } from "../lib/sso-cookie";
import type { LoginSession } from "../repositories/login-sessions";
import type { Client } from "../schemas/client";
import type { User } from "../schemas/user";
import { endAttempt } from "./attempt";
import { noAccess } from "./pages";

// Where every way of signing in ends: a single sign-on session, and a one-time code for the application.

export type Recorder = (
  outcome: "success" | "failure",
  reason: string | null,
  extra?: { actorId?: string; actorEmail?: string; clientId?: string },
) => Promise<void>;
export type SignInState = {
  client: Client;
  session: LoginSession;
  token: string;
  user: User;
  record: Recorder;
};

/** What a one-time code is issued for, and where it goes: the parts of an authorization request the code has to remember. */
export type CodeRequest = Pick<
  LoginSession,
  "redirectUri" | "scope" | "state" | "nonce" | "codeChallenge" | "codeChallengeMethod" | "claims"
>;

/** Issues the one-time code for a person who is signed in and sends the browser back to the application with it. */
export async function redirectWithCode(
  c: Context<AppEnv>,
  {
    client,
    userId,
    request,
    authTime,
    mfa,
  }: { client: Client; userId: string; request: CodeRequest; authTime: number; mfa: boolean },
) {
  const code = await c.var.repositories.codes.issue({
    clientRef: client.id,
    userId,
    redirectUri: request.redirectUri,
    scope: request.scope,
    nonce: request.nonce,
    codeChallenge: request.codeChallenge,
    codeChallengeMethod: request.codeChallengeMethod,
    authTime,
    mfa,
    claims: request.claims,
  });
  const target = new URL(request.redirectUri);
  target.searchParams.set("code", code);
  if (request.state) target.searchParams.set("state", request.state);
  target.searchParams.set("iss", issuerOf(c.req.url, c.var.realm.name));
  c.header("Cache-Control", "no-store");
  return c.redirect(target.toString(), 302);
}

/**
 * Everything is satisfied: start a single sign-on session, issue the one-time code, end the attempt, and send the browser back
 * to the application. `usedMfa` records whether a second factor was part of this sign-in, which later decides whether the
 * session may skip the sign-in page for a realm that requires one.
 */
export async function finishSignIn(
  c: Context<AppEnv>,
  { client, session, token, user, record }: SignInState,
  usedMfa: boolean,
) {
  const realm = c.var.realm;
  // The person proved who they are, but the application may be limited to some roles. Refuse before any session is started.
  if (!(await c.var.repositories.roles.mayUse(user.id, { clientRef: client.id }))) {
    await endAttempt(c, token);
    await record("failure", "no_access", { actorId: user.id, actorEmail: user.email, clientId: client.clientId });
    return noAccess(c, realm, client.name);
  }
  await c.var.repositories.users.recordSuccessfulLogin(user.id);
  // A new session for every interactive sign-in, never a reused one: whatever session the browser held before is ended,
  // so a session id planted before sign-in cannot become the signed-in one.
  const previous = getSsoToken(c);
  if (previous) await c.var.repositories.ssoSessions.delete(previous);
  const authTime = Math.floor(Date.now() / 1000);
  const ssoToken = await c.var.repositories.ssoSessions.create(
    { userId: user.id, mfa: usedMfa },
    realm.sessionMaxLifetime,
    authTime,
  );
  setSsoCookie(c, realm, ssoToken);
  await endAttempt(c, token);
  await record("success", null, { actorId: user.id, actorEmail: user.email, clientId: client.clientId });
  return redirectWithCode(c, { client, userId: user.id, request: session, authTime, mfa: usedMfa });
}
