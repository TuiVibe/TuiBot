export class OperationError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly retryable: boolean,
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = "OperationError";
  }
}

export async function fetchWithBudget(
  input: string | URL,
  init: RequestInit = {},
  options: { timeoutMs?: number; retries?: number } = {},
): Promise<Response> {
  const retries = options.retries ?? 1;
  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const response = await fetch(input, {
        ...init,
        signal: AbortSignal.timeout(options.timeoutMs ?? 15_000),
      });
      if (response.ok || response.status < 500 && response.status !== 429) return response;
      const retryAfter = parseRetryAfter(response.headers.get("retry-after"));
      if (attempt < retries) {
        await response.body?.cancel();
        await delay(retryAfter ?? Math.min(4 * (attempt + 1), 10));
        continue;
      }
      throw new OperationError(
        `Upstream returned HTTP ${response.status}`,
        "upstream_http_error",
        response.status >= 500 || response.status === 429,
        retryAfter,
      );
    } catch (error) {
      if (error instanceof OperationError) throw error;
      lastError = error;
      if (attempt === retries) break;
      await delay(Math.min(4 * (attempt + 1), 10));
    }
  }
  throw new OperationError("The upstream request timed out or failed", "upstream_timeout", true);
}

export function delay(seconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, Math.min(60, Math.max(0, seconds)) * 1000));
}

function parseRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds >= 0 ? Math.min(seconds, 60) : undefined;
}

export async function readTextBounded(response: Request | Response, limit: number): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: false });
  let size = 0;
  const chunks: string[] = [];
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw new OperationError("Resolver response is too large", "invalid_resolver_response", false);
      chunks.push(decoder.decode(value, { stream: true }));
    }
    chunks.push(decoder.decode());
    return chunks.join("");
  } finally {
    await reader.cancel().catch(() => {});
  }
}

/** Normalized MIME type (no parameters) from a fetch Response. */
export function contentTypeOf(response: Response): string {
  return (response.headers.get("content-type") || "").split(";")[0]!.toLowerCase();
}

/** Read a binary response body up to `limit` bytes; throws a non-retryable error when it is larger. */
export async function readBytesBounded(response: Response, limit: number): Promise<Uint8Array> {
  const declared = Number(response.headers.get("content-length") || "");
  if (Number.isFinite(declared) && declared > limit) {
    await response.body?.cancel().catch(() => {});
    throw new OperationError("Response body is too large", "invalid_media", false);
  }
  if (!response.body) return new Uint8Array(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw new OperationError("Response body is too large", "invalid_media", false);
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  const merged = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

let webhookKey: Promise<CryptoKey> | undefined;

function webhookSigningKey(): Promise<CryptoKey> {
  webhookKey ??= crypto.subtle.importKey(
    "raw", new TextEncoder().encode("TuiBot webhook verification v1"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  return webhookKey;
}

export async function verifySecret(actual: string | null, expected: string): Promise<boolean> {
  if (!actual) return false;
  const encoder = new TextEncoder();
  const key = await webhookSigningKey();
  const [left, right] = await Promise.all([
    crypto.subtle.sign("HMAC", key, encoder.encode(actual)),
    crypto.subtle.sign("HMAC", key, encoder.encode(expected)),
  ]);
  const a = new Uint8Array(left);
  const b = new Uint8Array(right);
  let different = 0;
  for (let i = 0; i < a.length; i++) different |= a[i]! ^ b[i]!;
  return different === 0;
}

export function safePublicError(error: unknown): string {
  return error instanceof OperationError ? error.code : "unexpected_error";
}
