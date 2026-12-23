-- The OpenID Connect `claims` request parameter: which claims an application asked for by name, as JSON
-- {"userinfo": ["name"], "id_token": ["email"]}. Carried from the request to the code, and on to refresh tokens, so refreshed
-- tokens still answer the original request. NULL when none were asked for.
ALTER TABLE login_sessions ADD COLUMN claims TEXT;
ALTER TABLE authorization_codes ADD COLUMN claims TEXT;
ALTER TABLE refresh_tokens ADD COLUMN claims TEXT;

-- Whether the sign-in a code was issued for used a second factor, for the ID token's acr. NULL for codes issued before this.
ALTER TABLE authorization_codes ADD COLUMN mfa INTEGER CHECK (mfa IS NULL OR mfa IN (0, 1));
