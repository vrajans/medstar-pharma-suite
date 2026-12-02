/** Error body: { error: { code, message, detail?, hint? } }. `code` is the Postgres SQLSTATE for database rule errors. */
export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public detail?: unknown) {
    super(message);
  }
}

export const unauthenticated = (msg = "Please sign in") => new ApiError(401, "UNAUTHENTICATED", msg);
export const forbidden = (msg = "Not allowed") => new ApiError(403, "42501", msg);
export const notFound = (msg = "Not found") => new ApiError(404, "NOT_FOUND", msg);
export const badRequest = (msg: string, detail?: unknown) => new ApiError(400, "VALIDATION", msg, detail);

interface PgLike { code?: string; message: string; detail?: string; hint?: string; severity?: string }

/** Business-rule SQLSTATEs raised by our posting functions and constraints: shown to the user as-is. */
const CLIENT_ERRORS: Record<string, number> = {
  "42501": 403, // insufficient_privilege
  "23505": 409, // unique_violation
  "23503": 409, // foreign_key_violation
  "23514": 422, // check_violation (stock, credit limit, Rx rules…)
  "23502": 422, // not_null_violation
  "23P01": 409, // exclusion_violation
  P0001: 422,   // raise exception
  P0002: 404,   // no_data_found
  "22P02": 400, // invalid_text_representation
  "22023": 400, // invalid_parameter_value
  "22003": 400, // numeric_value_out_of_range
  "22007": 400, // invalid_datetime_format
  "22008": 400, // datetime_field_overflow
  "22004": 400, // null_value_not_allowed
  "22001": 400, // string_data_right_truncation
  "40001": 409, // serialization_failure (retry)
  "40P01": 409, // deadlock_detected (retry)
  "55P03": 409, // lock_not_available
};

export function isPgError(e: unknown): e is PgLike {
  return typeof e === "object" && e !== null && "code" in e && typeof (e as PgLike).code === "string" && "severity" in e;
}

export function toApiError(e: unknown): { status: number; body: { error: { code: string; message: string; detail?: unknown; hint?: string } }; log: boolean } {
  if (e instanceof ApiError) return { status: e.status, body: { error: { code: e.code, message: e.message, ...(e.detail !== undefined ? { detail: e.detail } : {}) } }, log: e.status >= 500 };
  if (isPgError(e) && e.code) {
    const status = CLIENT_ERRORS[e.code];
    if (status) return { status, body: { error: { code: e.code, message: e.message, ...(e.detail ? { detail: e.detail } : {}), ...(e.hint ? { hint: e.hint } : {}) } }, log: false };
    if (e.code === "57014") return { status: 504, body: { error: { code: e.code, message: "The report took too long. Try a shorter date range." } }, log: true };
  }
  return { status: 500, body: { error: { code: "INTERNAL", message: "Something went wrong on the server. Please try again." } }, log: true };
}
