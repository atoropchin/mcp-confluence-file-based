import { Agent, fetch as undiciFetch } from "undici";

const REQUEST_TIMEOUT_MS = 30_000;
const MAX_REDIRECTIONS = 10;
const DEFAULT_MAX_TOTAL_PAGES = 5000;
const MAX_ERROR_BODY_CHARS = 500;
const MAX_PUBLIC_ERROR_SNIPPET_CHARS = 200;
// Resilience tuning. The numbers are judgment calls sized for an interactive MCP session, where
// a stuck tool call blocks the whole conversation:
// - writes get a longer timeout than reads (large page bodies / multipart uploads) but fewer
//   retry attempts, because a retried write that actually reached Confluence can be applied twice
//   (see docs/contracts.md, "Retries and idempotency");
// - backoff is exponential from 250ms capped at 2s, and an upstream `Retry-After` on 429 is
//   honored but capped at 15s so a misbehaving proxy cannot park a call for minutes;
// - the per-operation circuit breaker opens after 5 consecutive failed calls (not attempts) and
//   stays open for 30s, long enough to stop hammering a down instance without much delaying
//   recovery once it is back.
const FETCH_TIMEOUT_MS_READ = 30_000;
const FETCH_TIMEOUT_MS_WRITE = 45_000;
const RETRY_MAX_ATTEMPTS_READ = 3;
const RETRY_MAX_ATTEMPTS_WRITE = 2;
const RETRY_BASE_DELAY_MS = 250;
const RETRY_MAX_DELAY_MS = 2_000;
const RETRY_AFTER_MAX_DELAY_MS = 15_000;
const BREAKER_FAILURE_THRESHOLD = 5;
const BREAKER_OPEN_MS = 30_000;

const defaultAgent = new Agent({
  headersTimeout: REQUEST_TIMEOUT_MS,
  bodyTimeout: REQUEST_TIMEOUT_MS,
  maxRedirections: MAX_REDIRECTIONS,
});

const insecureAgent = new Agent({
  connect: { rejectUnauthorized: false },
  headersTimeout: REQUEST_TIMEOUT_MS,
  bodyTimeout: REQUEST_TIMEOUT_MS,
  maxRedirections: MAX_REDIRECTIONS,
});

type OperationKind = "read" | "write";

interface CircuitState {
  failures: number;
  openedUntilMs: number;
}

const circuitByOperation = new Map<string, CircuitState>();

export interface FetchErrorShape {
  message: string;
  code?: string;
}

export interface JsonPageResponse<T = unknown> {
  status: number;
  text: string;
  json: T | null;
  invalidJson?: boolean;
}

export interface JsonListResponse<T = unknown> {
  status: number;
  text: string;
  results: T[];
  invalidJson?: boolean;
}

interface LabelsListResponse<T = unknown> {
  status: number;
  text: string;
  labels: T[];
}

export interface CreatedLabelsResponse<T = unknown> {
  status: number;
  text: string;
  createdLabels: T[];
  invalidJson?: boolean;
}

interface ChildPagesListResponse<T = unknown> {
  status: number;
  text: string;
  pages: T[];
}

/**
 * Wraps an upstream-unavailability failure from `fetchConfluence`: either a network-level error
 * (DNS/connect/timeout/abort — anything thrown by undici itself, as opposed to an HTTP error
 * status) or the circuit breaker refusing a call because Confluence has been failing repeatedly
 * for that operation. This is the ONLY error type that dispatch maps to the `UpstreamError`
 * tool-error code; any other unexpected exception is treated as our own bug (`InternalError`)
 * rather than blamed on Confluence.
 */
export class UpstreamFetchError extends Error {
  constructor(cause: unknown) {
    super(formatFetchError(cause).message);
    this.name = "UpstreamFetchError";
    this.cause = cause;
  }
}

export function formatFetchError(e: unknown): FetchErrorShape {
  let message = e instanceof Error ? e.message : String(e);
  const cause = e instanceof Error ? e.cause : undefined;
  let code: string | undefined;
  if (cause instanceof Error) {
    message += `: ${cause.message}`;
    code = (cause as { code?: string }).code;
  } else if (cause !== undefined && cause !== null) {
    message += `: ${String(cause)}`;
  }
  return { message, code };
}

function truncateForError(text: string): string {
  return text.length > MAX_ERROR_BODY_CHARS ? `${text.slice(0, MAX_ERROR_BODY_CHARS)}...[truncated]` : text;
}

/** Trims a REST batch so that `alreadyCollected + result.length` never exceeds `hardLimit` (exact cap, no overshoot). */
function capBatch<T>(hardLimit: number, alreadyCollected: number, batch: T[]): T[] {
  const remaining = hardLimit - alreadyCollected;
  if (remaining <= 0) return [];
  return batch.slice(0, remaining);
}

export function publicErrorSnippet(text: string): string {
  const flat = String(text ?? "")
    .replace(/\s+/g, " ")
    .trim();
  if (!flat) return "No upstream error details.";
  const redactedUrls = flat.replace(/https?:\/\/\S+/gi, "[redacted-url]");
  const redactedMarkup = redactedUrls.replace(/<[^>]+>/g, "[redacted-markup]");
  if (redactedMarkup.length <= MAX_PUBLIC_ERROR_SNIPPET_CHARS) return redactedMarkup;
  return `${redactedMarkup.slice(0, MAX_PUBLIC_ERROR_SNIPPET_CHARS)}...[truncated]`;
}

function parseJsonIfSuccess<T>(status: number, text: string, successStatuses: number[]): JsonPageResponse<T> {
  if (!successStatuses.includes(status)) return { status, text, json: null };
  try {
    return { status, text, json: JSON.parse(text) as T };
  } catch {
    return {
      status,
      text: `Invalid JSON in HTTP ${status} response: ${truncateForError(text)}`,
      json: null,
      invalidJson: true,
    };
  }
}

type FetchOptions = NonNullable<Parameters<typeof undiciFetch>[1]>;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function retryDelayMs(attempt: number): number {
  const jitter = Math.floor(Math.random() * 100);
  const delay = RETRY_BASE_DELAY_MS * 2 ** Math.max(0, attempt - 1) + jitter;
  return Math.min(delay, RETRY_MAX_DELAY_MS);
}

/**
 * Parses a `Retry-After` header per RFC 9110 §10.2.3: either a non-negative integer
 * number of seconds, or an HTTP-date (IMF-fixdate). Returns `undefined` for missing,
 * malformed, or negative/past values so callers can fall back to exponential backoff.
 */
export function parseRetryAfterMs(headerValue: string | null | undefined): number | undefined {
  if (headerValue === null || headerValue === undefined) return undefined;
  const trimmed = headerValue.trim();
  if (!trimmed) return undefined;

  if (/^\d+$/.test(trimmed)) {
    const seconds = Number(trimmed);
    return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : undefined;
  }

  const dateMs = Date.parse(trimmed);
  if (Number.isNaN(dateMs)) return undefined;
  const deltaMs = dateMs - Date.now();
  return deltaMs >= 0 ? deltaMs : undefined;
}

/**
 * Chooses the delay before the next retry attempt. A 429 with a valid `Retry-After`
 * takes priority over exponential backoff, capped at `RETRY_AFTER_MAX_DELAY_MS` so a
 * server-requested wait can never stall the tool indefinitely.
 */
export function computeRetryDelayMs(attempt: number, status: number, retryAfterHeader?: string | null): number {
  if (status === 429) {
    const retryAfterMs = parseRetryAfterMs(retryAfterHeader);
    if (retryAfterMs !== undefined) {
      return Math.min(retryAfterMs, RETRY_AFTER_MAX_DELAY_MS);
    }
  }
  return retryDelayMs(attempt);
}

function shouldRetryStatus(status: number, kind: OperationKind): boolean {
  if (status === 429) return true;
  if (kind === "write") return status === 502 || status === 503 || status === 504;
  return status >= 500;
}

function shouldRetryError(err: unknown, kind: OperationKind): boolean {
  const formatted = formatFetchError(err);
  const code = String(formatted.code ?? "").toUpperCase();
  if (kind === "write") {
    return code === "UND_ERR_CONNECT_TIMEOUT" || code === "UND_ERR_HEADERS_TIMEOUT" || code === "UND_ERR_BODY_TIMEOUT";
  }
  return true;
}

function getBreaker(operation: string): CircuitState {
  let state = circuitByOperation.get(operation);
  if (!state) {
    state = { failures: 0, openedUntilMs: 0 };
    circuitByOperation.set(operation, state);
  }
  return state;
}

function assertBreakerAllows(operation: string): void {
  const now = Date.now();
  const state = getBreaker(operation);
  if (state.openedUntilMs > now) {
    // An open breaker means upstream (Confluence) has been failing repeatedly for this
    // operation, not that our own code is broken: surface it as UpstreamFetchError so dispatch
    // maps it to UpstreamError, same as any other upstream failure. formatFetchError leaves a
    // plain Error's message untouched (no `.cause` to append), so the operation/timestamp stay
    // intact in UpstreamFetchError.message.
    throw new UpstreamFetchError(
      new Error(`Circuit breaker open for ${operation} until ${new Date(state.openedUntilMs).toISOString()}`)
    );
  }
  if (state.openedUntilMs <= now && state.openedUntilMs !== 0) {
    state.openedUntilMs = 0;
    state.failures = 0;
  }
}

function markBreakerFailure(operation: string): void {
  const state = getBreaker(operation);
  state.failures += 1;
  if (state.failures >= BREAKER_FAILURE_THRESHOLD) {
    state.openedUntilMs = Date.now() + BREAKER_OPEN_MS;
  }
}

function markBreakerSuccess(operation: string): void {
  const state = getBreaker(operation);
  state.failures = 0;
  state.openedUntilMs = 0;
}

export async function fetchConfluence(
  target: string,
  options: FetchOptions,
  insecureTls: boolean,
  kind: OperationKind,
  operation: string,
  /**
   * Optional per-attempt body factory. Some request bodies (e.g. multipart `FormData`) are
   * safest when rebuilt fresh on every retry attempt rather than reused as-is; when provided,
   * this overrides `options.body` on each attempt instead of relying on Node's global fetch
   * being able to replay the same `FormData`/`Blob` instance across attempts.
   */
  bodyFactory?: () => FetchOptions["body"]
): Promise<Awaited<ReturnType<typeof undiciFetch>>> {
  assertBreakerAllows(operation);
  const maxAttempts = kind === "write" ? RETRY_MAX_ATTEMPTS_WRITE : RETRY_MAX_ATTEMPTS_READ;
  const timeoutMs = kind === "write" ? FETCH_TIMEOUT_MS_WRITE : FETCH_TIMEOUT_MS_READ;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const response = await undiciFetch(target, {
        ...options,
        ...(bodyFactory ? { body: bodyFactory() } : {}),
        signal: AbortSignal.timeout(timeoutMs),
        redirect: "follow",
        dispatcher: insecureTls ? insecureAgent : defaultAgent,
      } as FetchOptions);

      if (attempt < maxAttempts && shouldRetryStatus(response.status, kind)) {
        const retryAfterHeader = response.headers.get("retry-after");
        await response.body?.cancel();
        await sleep(computeRetryDelayMs(attempt, response.status, retryAfterHeader));
        continue;
      }

      // Reached only once per logical fetchConfluence call (final attempt, or a
      // non-retryable status): the breaker must be marked exactly once here,
      // not once per retry attempt.
      if (response.status >= 500 || response.status === 429) {
        markBreakerFailure(operation);
      } else {
        markBreakerSuccess(operation);
      }
      return response;
    } catch (err) {
      if (attempt < maxAttempts && shouldRetryError(err, kind)) {
        await sleep(retryDelayMs(attempt));
        continue;
      }
      // All attempts exhausted (or error is non-retryable): mark the breaker
      // exactly once for this logical call before propagating the error.
      markBreakerFailure(operation);
      throw new UpstreamFetchError(err);
    }
  }

  throw new Error(`Unexpected fetch retry loop exit for ${operation}`);
}

export function buildAuthHeaders(pat: string): Record<string, string> {
  return {
    Accept: "application/json",
    Authorization: `Bearer ${pat}`,
  };
}

export async function fetchPageJsonById(
  baseUrl: string,
  pageId: string,
  pat: string,
  insecureTls: boolean
): Promise<JsonPageResponse> {
  const target = `${baseUrl}/rest/api/content/${encodeURIComponent(pageId)}?expand=body.storage,version,space,ancestors,history`;
  const options = { method: "GET", headers: buildAuthHeaders(pat) };
  const r = await fetchConfluence(target, options, insecureTls, "read", "fetchPageJsonById");
  const text = await r.text();
  return parseJsonIfSuccess(r.status, text, [200]);
}

export async function fetchPageJsonByDisplay(
  baseUrl: string,
  spaceKey: string,
  title: string,
  pat: string,
  insecureTls: boolean
): Promise<JsonListResponse> {
  const q = new URLSearchParams({ spaceKey, title, expand: "body.storage,version,space,ancestors,history" });
  const target = `${baseUrl}/rest/api/content?${q.toString()}`;
  const options = { method: "GET", headers: buildAuthHeaders(pat) };
  const r = await fetchConfluence(target, options, insecureTls, "read", "fetchPageJsonByDisplay");
  const text = await r.text();
  if (r.status !== 200) return { status: r.status, text, results: [] };
  try {
    const data = JSON.parse(text) as { results?: unknown[] };
    return { status: r.status, text, results: Array.isArray(data.results) ? data.results : [] };
  } catch {
    return {
      status: r.status,
      text: `Invalid JSON in HTTP ${r.status} response: ${truncateForError(text)}`,
      results: [],
      invalidJson: true,
    };
  }
}

interface CreatePageInput {
  title: string;
  parentId: string;
  spaceKey: string;
  bodyStorage: string;
}

export async function createPage(
  baseUrl: string,
  pat: string,
  insecureTls: boolean,
  payload: CreatePageInput
): Promise<JsonPageResponse> {
  const target = `${baseUrl}/rest/api/content?expand=version,space,ancestors`;
  const options = {
    method: "POST",
    headers: { ...buildAuthHeaders(pat), "Content-Type": "application/json" },
    body: JSON.stringify({
      type: "page",
      title: payload.title,
      space: { key: payload.spaceKey },
      ancestors: [{ id: String(payload.parentId) }],
      body: { storage: { value: payload.bodyStorage, representation: "storage" } },
    }),
  };
  const r = await fetchConfluence(target, options, insecureTls, "write", "createPage");
  const text = await r.text();
  return parseJsonIfSuccess(r.status, text, [200, 201]);
}

interface UpdatePageInput {
  pageId: string;
  pageType: string;
  title: string;
  spaceKey: string;
  bodyStorage: string;
  versionNumber: number;
  minorEdit?: boolean;
  versionMessage?: string;
}

export async function updatePage(
  baseUrl: string,
  pat: string,
  insecureTls: boolean,
  payload: UpdatePageInput
): Promise<JsonPageResponse> {
  const target = `${baseUrl}/rest/api/content/${encodeURIComponent(payload.pageId)}?expand=version,space,ancestors`;
  const options = {
    method: "PUT",
    headers: { ...buildAuthHeaders(pat), "Content-Type": "application/json" },
    body: JSON.stringify({
      id: String(payload.pageId),
      type: payload.pageType,
      title: payload.title,
      space: { key: payload.spaceKey },
      body: { storage: { value: payload.bodyStorage, representation: "storage" } },
      version: {
        number: payload.versionNumber,
        minorEdit: payload.minorEdit ?? false,
        message: payload.versionMessage ?? "",
      },
    }),
  };
  const r = await fetchConfluence(target, options, insecureTls, "write", "updatePage");
  const text = await r.text();
  return parseJsonIfSuccess(r.status, text, [200]);
}

interface MovePageInput {
  pageId: string;
  pageType: string;
  title: string;
  spaceKey: string;
  bodyStorage: string;
  newParentId: string;
  versionNumber: number;
}

export async function movePage(
  baseUrl: string,
  pat: string,
  insecureTls: boolean,
  payload: MovePageInput
): Promise<JsonPageResponse> {
  const target = `${baseUrl}/rest/api/content/${encodeURIComponent(payload.pageId)}?expand=version,space,ancestors`;
  const options = {
    method: "PUT",
    headers: { ...buildAuthHeaders(pat), "Content-Type": "application/json" },
    body: JSON.stringify({
      id: String(payload.pageId),
      type: payload.pageType,
      title: payload.title,
      space: { key: payload.spaceKey },
      body: { storage: { value: payload.bodyStorage, representation: "storage" } },
      ancestors: [{ id: String(payload.newParentId) }],
      version: { number: payload.versionNumber },
    }),
  };
  const r = await fetchConfluence(target, options, insecureTls, "write", "movePage");
  const text = await r.text();
  return parseJsonIfSuccess(r.status, text, [200]);
}

export async function fetchAllChildPages(
  baseUrl: string,
  pageId: string,
  pat: string,
  insecureTls: boolean,
  pageLimit: number,
  maxTotalPages: number
): Promise<ChildPagesListResponse> {
  const limit = Math.min(Math.max(Number(pageLimit) || 50, 1), 250);
  const hardLimit = Math.max(1, Math.floor(Number(maxTotalPages) || DEFAULT_MAX_TOTAL_PAGES));
  const pages: unknown[] = [];
  let start = 0;

  for (;;) {
    const qs = new URLSearchParams({ start: String(start), limit: String(limit), expand: "space,version,extensions" });
    const target = `${baseUrl}/rest/api/content/${encodeURIComponent(pageId)}/child/page?${qs}`;
    const options = { method: "GET", headers: buildAuthHeaders(pat) };
    const r = await fetchConfluence(target, options, insecureTls, "read", "fetchAllChildPages");
    const text = await r.text();
    if (r.status !== 200) return { status: r.status, text, pages };

    let data: { results?: unknown[] };
    try {
      data = JSON.parse(text) as { results?: unknown[] };
    } catch {
      return { status: r.status, text: `Invalid JSON: ${truncateForError(text)}`, pages };
    }

    const batch = Array.isArray(data.results) ? data.results : [];
    pages.push(...capBatch(hardLimit, pages.length, batch));
    if (batch.length < limit || pages.length >= hardLimit) break;
    start += limit;
  }

  return { status: 200, text: "", pages };
}

export async function searchContent(
  baseUrl: string,
  pat: string,
  insecureTls: boolean,
  cql: string,
  pageLimit: number,
  maxTotalPages: number
): Promise<JsonListResponse> {
  const limit = Math.min(Math.max(Number(pageLimit) || 50, 1), 250);
  const hardLimit = Math.max(1, Math.floor(Number(maxTotalPages) || DEFAULT_MAX_TOTAL_PAGES));
  const results: unknown[] = [];
  let start = 0;

  for (;;) {
    const qs = new URLSearchParams({
      cql,
      start: String(start),
      limit: String(limit),
      expand: "space,version,history",
    });
    const target = `${baseUrl}/rest/api/content/search?${qs}`;
    const options = { method: "GET", headers: buildAuthHeaders(pat) };
    const r = await fetchConfluence(target, options, insecureTls, "read", "searchContent");
    const text = await r.text();
    if (r.status !== 200) return { status: r.status, text, results };

    let data: { results?: unknown[] };
    try {
      data = JSON.parse(text) as { results?: unknown[] };
    } catch {
      return {
        status: r.status,
        text: `Invalid JSON: ${truncateForError(text)}`,
        results,
        invalidJson: true,
      };
    }

    const batch = Array.isArray(data.results) ? data.results : [];
    results.push(...capBatch(hardLimit, results.length, batch));
    if (batch.length < limit || results.length >= hardLimit) break;
    start += limit;
  }

  return { status: 200, text: "", results };
}

/** Paginates `GET .../label` up to `maxTotalPages` items with an exact hard cap (no overshoot). */
export async function fetchAllPageLabels(
  baseUrl: string,
  pageId: string,
  pat: string,
  insecureTls: boolean,
  maxTotalPages: number,
  pageLimit = 200
): Promise<LabelsListResponse> {
  const limit = Math.min(Math.max(Number(pageLimit) || 200, 1), 500);
  const hardLimit = Math.max(1, Math.floor(Number(maxTotalPages) || DEFAULT_MAX_TOTAL_PAGES));
  const labels: unknown[] = [];
  let start = 0;

  for (;;) {
    const qs = new URLSearchParams({ start: String(start), limit: String(limit) });
    const target = `${baseUrl}/rest/api/content/${encodeURIComponent(pageId)}/label?${qs}`;
    const options = { method: "GET", headers: buildAuthHeaders(pat) };
    const r = await fetchConfluence(target, options, insecureTls, "read", "fetchAllPageLabels");
    const text = await r.text();
    if (r.status !== 200) return { status: r.status, text, labels };

    let data: { results?: unknown[] };
    try {
      data = JSON.parse(text) as { results?: unknown[] };
    } catch {
      return { status: r.status, text: `Invalid JSON: ${truncateForError(text)}`, labels };
    }

    const batch = Array.isArray(data.results) ? data.results : [];
    labels.push(...capBatch(hardLimit, labels.length, batch));
    if (batch.length < limit || labels.length >= hardLimit) break;
    start += limit;
  }

  return { status: 200, text: "", labels };
}

export async function addPageLabels(
  baseUrl: string,
  pageId: string,
  pat: string,
  insecureTls: boolean,
  labelNames: string[]
): Promise<CreatedLabelsResponse> {
  const target = `${baseUrl}/rest/api/content/${encodeURIComponent(pageId)}/label`;
  const body = labelNames.map((name) => ({ prefix: "global", name }));
  const options = {
    method: "POST",
    headers: { ...buildAuthHeaders(pat), "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
  const r = await fetchConfluence(target, options, insecureTls, "write", "addPageLabels");
  const text = await r.text();
  if (r.status !== 200 && r.status !== 201) return { status: r.status, text, createdLabels: [] };
  try {
    const data = JSON.parse(text) as { results?: unknown[] };
    return { status: r.status, text, createdLabels: Array.isArray(data.results) ? data.results : [] };
  } catch {
    return {
      status: r.status,
      text: `Invalid JSON in HTTP ${r.status} response: ${truncateForError(text)}`,
      createdLabels: [],
      invalidJson: true,
    };
  }
}

export async function removePageLabel(
  baseUrl: string,
  pageId: string,
  pat: string,
  insecureTls: boolean,
  labelName: string
): Promise<{ status: number; text: string }> {
  const qs = new URLSearchParams({ name: labelName });
  const target = `${baseUrl}/rest/api/content/${encodeURIComponent(pageId)}/label?${qs}`;
  const options = { method: "DELETE", headers: buildAuthHeaders(pat) };
  const r = await fetchConfluence(target, options, insecureTls, "write", "removePageLabel");
  return { status: r.status, text: await r.text() };
}

interface AttachmentsListResponse<T = unknown> {
  status: number;
  text: string;
  attachments: T[];
}

/** Paginates `GET .../child/attachment` up to `hardLimit` items with an exact hard cap (no overshoot). */
export async function fetchPageAttachments(
  baseUrl: string,
  pageId: string,
  pat: string,
  insecureTls: boolean,
  hardLimit: number
): Promise<AttachmentsListResponse> {
  const cap = Math.max(1, Math.floor(Number(hardLimit) || 1));
  const limit = Math.min(cap, 100);
  const attachments: unknown[] = [];
  let start = 0;

  for (;;) {
    const qs = new URLSearchParams({ start: String(start), limit: String(limit), expand: "history,version" });
    const target = `${baseUrl}/rest/api/content/${encodeURIComponent(pageId)}/child/attachment?${qs}`;
    const options = { method: "GET", headers: buildAuthHeaders(pat) };
    const r = await fetchConfluence(target, options, insecureTls, "read", "fetchPageAttachments");
    const text = await r.text();
    if (r.status !== 200) return { status: r.status, text, attachments };

    let data: { results?: unknown[] };
    try {
      data = JSON.parse(text) as { results?: unknown[] };
    } catch {
      return { status: r.status, text: `Invalid JSON: ${truncateForError(text)}`, attachments };
    }

    const batch = Array.isArray(data.results) ? data.results : [];
    attachments.push(...capBatch(cap, attachments.length, batch));
    if (batch.length < limit || attachments.length >= cap) break;
    start += limit;
  }

  return { status: 200, text: "", attachments };
}

/** Exact (case-sensitive) filename lookup used for upload create-vs-new-version detection. */
export async function fetchAttachmentByFilename(
  baseUrl: string,
  pageId: string,
  filename: string,
  pat: string,
  insecureTls: boolean
): Promise<JsonListResponse> {
  const qs = new URLSearchParams({ filename, expand: "history,version" });
  const target = `${baseUrl}/rest/api/content/${encodeURIComponent(pageId)}/child/attachment?${qs}`;
  const options = { method: "GET", headers: buildAuthHeaders(pat) };
  const r = await fetchConfluence(target, options, insecureTls, "read", "fetchAttachmentByFilename");
  const text = await r.text();
  if (r.status !== 200) return { status: r.status, text, results: [] };
  try {
    const data = JSON.parse(text) as { results?: unknown[] };
    return { status: r.status, text, results: Array.isArray(data.results) ? data.results : [] };
  } catch {
    return {
      status: r.status,
      text: `Invalid JSON in HTTP ${r.status} response: ${truncateForError(text)}`,
      results: [],
      invalidJson: true,
    };
  }
}

/** Follow-up GET used when an upload response omits `history`/`version`. */
export async function fetchAttachmentById(
  baseUrl: string,
  attachmentId: string,
  pat: string,
  insecureTls: boolean
): Promise<JsonPageResponse> {
  const target = `${baseUrl}/rest/api/content/${encodeURIComponent(attachmentId)}?expand=history,version`;
  const options = { method: "GET", headers: buildAuthHeaders(pat) };
  const r = await fetchConfluence(target, options, insecureTls, "read", "fetchAttachmentById");
  const text = await r.text();
  return parseJsonIfSuccess(r.status, text, [200]);
}

export interface AttachmentUploadPayload {
  filename: string;
  buffer: Buffer;
}

/**
 * Node 20 / undici global `FormData`+`Blob`; the runtime sets `multipart/form-data` with a
 * boundary automatically and must not be overridden with a manual `Content-Type` header.
 */
function buildAttachmentFormData(payload: AttachmentUploadPayload): FormData {
  const form = new FormData();
  form.append("file", new Blob([payload.buffer]), payload.filename);
  form.append("minorEdit", "true");
  return form;
}

function attachmentHeaders(pat: string): Record<string, string> {
  // The Confluence Server/DC XSRF filter rejects multipart writes without this header.
  return { ...buildAuthHeaders(pat), "X-Atlassian-Token": "no-check" };
}

/** Creates a new attachment. Confluence responds with `{results: [attachment]}`. */
export async function uploadAttachment(
  baseUrl: string,
  pageId: string,
  pat: string,
  insecureTls: boolean,
  payload: AttachmentUploadPayload
): Promise<JsonPageResponse> {
  const target = `${baseUrl}/rest/api/content/${encodeURIComponent(pageId)}/child/attachment`;
  const options = { method: "POST", headers: attachmentHeaders(pat) };
  const r = await fetchConfluence(target, options, insecureTls, "write", "uploadAttachment", () =>
    buildAttachmentFormData(payload)
  );
  const text = await r.text();
  return parseJsonIfSuccess(r.status, text, [200, 201]);
}

/** Uploads a new version of an existing attachment. Confluence responds with a bare attachment object, no `results` wrapper. */
export async function uploadAttachmentVersion(
  baseUrl: string,
  pageId: string,
  attachmentId: string,
  pat: string,
  insecureTls: boolean,
  payload: AttachmentUploadPayload
): Promise<JsonPageResponse> {
  const target = `${baseUrl}/rest/api/content/${encodeURIComponent(pageId)}/child/attachment/${encodeURIComponent(attachmentId)}/data`;
  const options = { method: "POST", headers: attachmentHeaders(pat) };
  const r = await fetchConfluence(target, options, insecureTls, "write", "uploadAttachmentVersion", () =>
    buildAttachmentFormData(payload)
  );
  const text = await r.text();
  return parseJsonIfSuccess(r.status, text, [200, 201]);
}
