/**
 * Client-side API helper for B01 pages. Every mutation sends an
 * `Idempotency-Key: crypto.randomUUID()` header, as the contracts require.
 * Server error envelopes are surfaced as plain Arabic-safe messages
 * (code + message from the server, never a stack trace).
 */
"use client";

export class ApiClientError extends Error {
  code: string;
  status: number;
  fieldErrors?: Record<string, string[]>;

  constructor(code: string, message: string, status: number, fieldErrors?: Record<string, string[]>) {
    super(message);
    this.code = code;
    this.status = status;
    this.fieldErrors = fieldErrors;
  }
}

export async function apiFetch<T>(
  path: string,
  init: { method?: string; body?: unknown; idempotent?: boolean } = {},
): Promise<T> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const method = init.method ?? "GET";
  if (init.idempotent ?? (method !== "GET")) {
    headers["Idempotency-Key"] = crypto.randomUUID();
  }
  const res = await fetch(path, {
    method,
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const json: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const err = (json as { error?: { code?: string; message?: string; fieldErrors?: Record<string, string[]> } } | null)?.error;
    throw new ApiClientError(
      err?.code ?? "UNKNOWN",
      err?.message ?? `تعذّر تنفيذ الطلب (HTTP ${res.status})`,
      res.status,
      err?.fieldErrors,
    );
  }
  // 204 (e.g. revoke) carries no body — res.json() above resolved to
  // null, and reading `.data` off it would throw.
  if (res.status === 204 || json === null) return undefined as T;
  return (json as { data: T }).data;
}
