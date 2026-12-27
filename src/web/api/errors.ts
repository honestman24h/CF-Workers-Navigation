import { ApiError } from '@shared/api/client';

export function isAbortError(error: unknown): boolean {
  return (error instanceof DOMException || error instanceof Error) && error.name === 'AbortError';
}

export function isUnauthorizedError(error: unknown): boolean {
  return (
    (error instanceof ApiError && error.status === 401) ||
    (typeof error === 'object' &&
      error !== null &&
      'status' in error &&
      (error as { status?: unknown }).status === 401)
  );
}

export function isStaleStateError(error: unknown): boolean {
  const status =
    error instanceof ApiError
      ? error.status
      : typeof error === 'object' && error !== null && 'status' in error
        ? (error as { status?: unknown }).status
        : undefined;
  return status === 404 || status === 409;
}
