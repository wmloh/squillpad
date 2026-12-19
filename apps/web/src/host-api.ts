import { accessHeaders } from "./host-access";

const REPOSITORY_OPERATION_IN_PROGRESS_MESSAGE =
  "Repository snapshot operation in progress; retry shortly";
const REPOSITORY_OPERATION_RETRY_DELAYS_MS = [250, 500, 1_000, 2_000] as const;

export type RepositoryRetryNotice = (attempt: number, maximumAttempts: number) => void;

class RepositoryOperationInProgressError extends Error {
  constructor() {
    super(REPOSITORY_OPERATION_IN_PROGRESS_MESSAGE);
    this.name = "RepositoryOperationInProgressError";
  }
}

class RepositoryOperationRetryExhaustedError extends Error {
  constructor() {
    super(
      "The notebook is still being updated from its repository. Retry opening the notebook shortly.",
    );
    this.name = "RepositoryOperationRetryExhaustedError";
  }
}

export function isRepositoryOperationInProgress(error: unknown): boolean {
  return error instanceof RepositoryOperationInProgressError;
}

export function isRepositoryOperationRetryExhausted(
  error: unknown,
): error is RepositoryOperationRetryExhaustedError {
  return error instanceof RepositoryOperationRetryExhaustedError;
}
export async function requestJson<T>(url: string, init: RequestInit): Promise<T> {
  const headers = new Headers(init.headers);
  for (const [key, value] of Object.entries(accessHeaders())) headers.set(key, value);
  const response = await fetch(url, { ...init, headers, cache: "no-store" });
  const value: unknown = await response.json().catch(() => undefined);
  if (response.status === 401)
    throw new Error("Access denied. Open the authorized connection link shown by the host.");
  if (!response.ok) {
    const message =
      typeof value === "object" && value !== null && "error" in value
        ? String(value.error)
        : `Request failed (${response.status})`;
    if (response.status === 409 && message.includes("Repository snapshot operation in progress")) {
      throw new RepositoryOperationInProgressError();
    }
    throw new Error(message);
  }
  return value as T;
}

export async function withRepositoryOperationRetry<T>(
  request: () => Promise<T>,
  onRetry?: RepositoryRetryNotice,
): Promise<T> {
  const maximumAttempts = REPOSITORY_OPERATION_RETRY_DELAYS_MS.length + 1;
  for (let attempt = 1; attempt <= maximumAttempts; attempt += 1) {
    try {
      return await request();
    } catch (error) {
      if (!(error instanceof RepositoryOperationInProgressError)) throw error;
      if (attempt === maximumAttempts) throw new RepositoryOperationRetryExhaustedError();
      onRetry?.(attempt, maximumAttempts);
      const delay = REPOSITORY_OPERATION_RETRY_DELAYS_MS[attempt - 1];
      await new Promise<void>((resolve) => window.setTimeout(resolve, delay));
    }
  }
  throw new RepositoryOperationRetryExhaustedError();
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
