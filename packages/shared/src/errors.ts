export const ERROR_CODES = {
  UNAUTHORIZED: "UNAUTHORIZED",
  FORBIDDEN: "FORBIDDEN",
  NOT_FOUND_OR_DENIED: "NOT_FOUND_OR_DENIED",
  VALIDATION_ERROR: "VALIDATION_ERROR",
  RATE_LIMITED: "RATE_LIMITED",
  ID_COLLISION: "ID_COLLISION",
  ILLEGAL_TRANSITION: "ILLEGAL_TRANSITION",
  IMMUTABLE_RECORD: "IMMUTABLE_RECORD",
  SETUP_REQUIRED: "SETUP_REQUIRED",
  CONFLICT: "CONFLICT",
  INTERNAL_ERROR: "INTERNAL_ERROR"
} as const;

export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

export class AppError extends Error {
  public readonly code: ErrorCode;
  public readonly status: number;
  public readonly details?: Record<string, unknown>;

  constructor(
    code: ErrorCode,
    message: string,
    status = 400,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = "AppError";
    this.code = code;
    this.status = status;
    if (details !== undefined) {
      this.details = details;
    }
  }
}

export function isAppError(err: unknown): err is AppError {
  return err instanceof AppError;
}
