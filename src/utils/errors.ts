export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ValidationError";
  }
}

export interface ApiErrorDetails {
  headers?: Headers;
  retryAfterMs?: number;
  rateLimitResetAt?: number;
}

export class ApiError extends Error {
  headers?: Headers;
  retryAfterMs?: number;
  rateLimitResetAt?: number;

  constructor(
    message: string,
    public statusCode?: number,
    details?: ApiErrorDetails,
  ) {
    super(message);
    this.name = "ApiError";
    this.headers = details?.headers;
    this.retryAfterMs = details?.retryAfterMs;
    this.rateLimitResetAt = details?.rateLimitResetAt;
  }
}

export class FileParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FileParseError";
  }
}
