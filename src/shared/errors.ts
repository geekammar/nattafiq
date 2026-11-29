/**
 * Stable error codes and the API error envelope.
 * Source: Domain Architecture §10, Technical Design §4.
 * Never include stack traces or PII in an error response.
 */

export type ErrorCode =
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "INVALID_STATE"
  | "STALE_OFFER"
  | "CAPACITY_FULL"
  | "DEADLINE_PASSED"
  | "POLICY_DISABLED"
  | "VALIDATION"
  | "RATE_LIMITED"
  | "UNAUTHORIZED"
  | "CONFLICT"
  | "INTERNAL";

export const ERROR_HTTP_STATUS: Record<ErrorCode, number> = {
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  INVALID_STATE: 409,
  STALE_OFFER: 409,
  CAPACITY_FULL: 409,
  DEADLINE_PASSED: 409,
  POLICY_DISABLED: 422,
  VALIDATION: 400,
  RATE_LIMITED: 429,
  UNAUTHORIZED: 401,
  CONFLICT: 409,
  INTERNAL: 500,
};

export class ApiError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly retryable: boolean;
  readonly fieldErrors?: Record<string, string[]>;

  constructor(
    code: ErrorCode,
    message: string,
    options?: { retryable?: boolean; fieldErrors?: Record<string, string[]> },
  ) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.status = ERROR_HTTP_STATUS[code];
    this.retryable = options?.retryable ?? code === "RATE_LIMITED";
    this.fieldErrors = options?.fieldErrors;
  }
}

export interface ErrorEnvelope {
  error: {
    code: ErrorCode;
    message: string;
    retryable: boolean;
    requestId: string;
    fieldErrors?: Record<string, string[]>;
  };
}

export function errorEnvelope(
  error: ApiError,
  requestId: string,
): ErrorEnvelope {
  return {
    error: {
      code: error.code,
      message: error.message,
      retryable: error.retryable,
      requestId,
      ...(error.fieldErrors ? { fieldErrors: error.fieldErrors } : {}),
    },
  };
}

export function successEnvelope<T>(data: T): { data: T } {
  return { data };
}
