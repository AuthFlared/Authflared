/**
 * How many sign-in attempts an account gets before it is locked, and for how long. Wrong passwords, emailed codes and
 * authenticator codes all draw on this one budget, so trying a different method never buys more guesses.
 */
export const ACCOUNT_LOCKOUT = { maxAttempts: 5, seconds: 15 * 60 } as const;
