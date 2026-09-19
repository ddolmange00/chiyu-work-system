export type ErrorCode = 'VALIDATION_FAILED' | 'AUTH_REQUIRED' | 'DEVICE_PENDING' | 'DEVICE_REVOKED' | 'FORBIDDEN' | 'NOT_FOUND' | 'CONFLICT' | 'PERSISTENCE_FAILED' | 'DEPENDENCY_UNAVAILABLE' | 'INTERNAL_ERROR';

export class AppError extends Error {
  constructor(public readonly status: number, public readonly code: ErrorCode, message: string, public readonly retryable = false) {
    super(message);
  }
}

