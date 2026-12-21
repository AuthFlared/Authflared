/** The body of a 422 that points at the fields that were wrong. */
export const validationError = (issues: { path: string; message: string }[]) => ({
  error: { code: "validation_error" as const, message: "The request is invalid.", issues },
});
