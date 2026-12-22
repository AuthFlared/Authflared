// The realm whose users administer Authflared, and the OAuth client the admin console signs in with.
export const MASTER_REALM = "master";
export const ADMIN_CLIENT_ID = "admin-console";
/** For the first administrator, who can do everything. The same as in scripts/bootstrap-admin.mjs. */
export const MIN_ADMIN_PASSWORD_LENGTH = 12;

/**
 * The one scope a machine (client_credentials) caller can hold in the master realm. It lets CI create and manage SERVICE clients
 * (confidential, client_credentials only) in the other realms, so a deploy can give a worker its own client. It does not reach
 * users, roles, realms, or any client a person signs in to, and never the master realm itself.
 */
export const MACHINE_ADMIN_SCOPE = "admin:service-clients";
/** The scopes a machine admin may grant to the service clients it manages. A machine admin can never grant users:invite and the like. */
export const MACHINE_GRANTABLE_SERVICE_SCOPES: readonly string[] = ["permissions:read"];
