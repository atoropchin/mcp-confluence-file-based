import { URL as NodeURL } from "node:url";
import { publicErrorSnippet } from "./confluence-api.js";
import type { ResolveDeps } from "./app-types.js";
import { firstNonEmpty } from "./env.js";
import { ToolError } from "./tool-error.js";

export type ParsedPageRef =
  | { kind: "id"; pageId: string }
  | { kind: "display"; spaceKey: string; title: string }
  | null;

interface DisplayResultPage {
  id: string;
}

function sameOrigin(a: string, b: string): boolean {
  return new NodeURL(a).origin.toLowerCase() === new NodeURL(b).origin.toLowerCase();
}

/**
 * Parses a user-supplied Confluence page reference (full URL or absolute path) into either a
 * numeric page id or a spaceKey+title pair. Supported forms, checked in this order:
 *
 * 1. `?pageId=<digits>` anywhere in the query string (e.g. /pages/viewpage.action?pageId=123) -
 *    wins over any path pattern; a non-numeric pageId is rejected rather than falling through.
 * 2. `/display/<SPACE>/<Title>` and `/wiki/display/<SPACE>/<Title>` - resolved to spaceKey+title
 *    (`+` and percent-encoding are decoded); the caller must look the id up via search.
 * 3. `/spaces/<SPACE>/pages/<digits>[/...]` and `/wiki/spaces/...` ("pretty" URLs) - the numeric
 *    segment is taken as the page id.
 *
 * Full URLs must share the origin with `baseUrl` (an InvalidParams is thrown otherwise, so a
 * reference to a different Confluence never resolves against this one). Anything unrecognized
 * returns null and the caller decides how to report it.
 */
export function parseConfluencePageRef(raw: string, baseUrl: string): ParsedPageRef {
  const s = String(raw ?? "").trim();
  if (!s) return null;

  let pathname = "";
  let search = "";

  try {
    if (s.startsWith("http://") || s.startsWith("https://")) {
      const u = new NodeURL(s);
      const b = new NodeURL(baseUrl);
      if (!sameOrigin(u.href, b.href)) {
        throw new Error(`pageUrl origin must match baseUrl origin (${b.origin})`);
      }
      pathname = u.pathname;
      search = u.search;
    } else if (s.startsWith("/")) {
      const q = s.indexOf("?");
      pathname = q >= 0 ? s.slice(0, q) : s;
      search = q >= 0 ? s.slice(q) : "";
    } else {
      return null;
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new ToolError("InvalidParams", msg.startsWith("pageUrl") ? msg : `Invalid pageUrl: ${msg}`);
  }

  const sp = new NodeURL(`http://x${search}`).searchParams;
  const fromQuery = firstNonEmpty(sp.get("pageId"));
  if (fromQuery) {
    if (!/^[0-9]+$/.test(fromQuery)) {
      throw new ToolError(
        "InvalidParams",
        `Invalid pageId in pageUrl query string: expected digits only, got ${JSON.stringify(fromQuery)}`
      );
    }
    return { kind: "id", pageId: fromQuery };
  }

  const displayPatterns = [
    /\/display\/([^/]+)\/(.+)$/,
    /\/wiki\/display\/([^/]+)\/(.+)$/,
  ];
  for (const re of displayPatterns) {
    const m = pathname.match(re);
    if (!m) continue;
    let spaceKey: string;
    let title: string;
    try {
      // decodeURIComponent throws URIError on malformed percent-encoding (e.g. a stray
      // "%" not followed by two hex digits); that is bad user input, not a server bug.
      spaceKey = decodeURIComponent(m[1].replace(/\+/g, " ")).trim();
      title = decodeURIComponent(m[2].replace(/\+/g, " ")).trim();
    } catch {
      throw new ToolError(
        "InvalidParams",
        `pageUrl contains invalid percent-encoding in the /display/ path: ${JSON.stringify(pathname)}`
      );
    }
    if (spaceKey && title) return { kind: "display", spaceKey, title };
  }

  const prettyPatterns = [
    /\/spaces\/[^/]+\/pages\/(\d+)(?:\/|$)/,
    /\/wiki\/spaces\/[^/]+\/pages\/(\d+)(?:\/|$)/,
  ];
  for (const re of prettyPatterns) {
    const m = pathname.match(re);
    if (m) return { kind: "id", pageId: m[1] };
  }

  return null;
}

export async function resolvePageRef(
  pageUrlArg: string,
  pageIdArg: string,
  baseUrl: string,
  pat: string,
  insecureTls: boolean,
  deps: ResolveDeps,
  pageIdField = "pageId",
  pageUrlField = "pageUrl"
): Promise<{ resolvedId: string; firstResult?: DisplayResultPage }> {
  const resolvedIdArg = firstNonEmpty(pageIdArg);
  if (resolvedIdArg) {
    return { resolvedId: resolvedIdArg };
  }

  if (!pageUrlArg) {
    throw new ToolError("InvalidParams", `${pageIdField} or ${pageUrlField} is required`);
  }

  const parsed = parseConfluencePageRef(pageUrlArg, baseUrl);
  if (!parsed) {
    throw new ToolError(
      "InvalidParams",
      `Could not parse ${pageUrlField}. Use a full URL or path like /display/SPACEKEY/Page+Title, ` +
        "or include pageId= in the query string."
    );
  }

  if (parsed.kind === "id") {
    return { resolvedId: parsed.pageId };
  }

  const { status, text, results } = await deps.fetchPageJsonByDisplay(
    baseUrl,
    parsed.spaceKey,
    parsed.title,
    pat,
    insecureTls
  );
  if (status !== 200) {
    throw new ToolError("UpstreamError", `Error resolving display URL: HTTP ${status}\n\n${publicErrorSnippet(text)}`);
  }
  const pages = results.filter((r): r is DisplayResultPage => Boolean(r && typeof r === "object" && "id" in r));
  if (pages.length === 0) {
    throw new ToolError(
      "UpstreamError",
      `No page found for spaceKey=${parsed.spaceKey} title=${JSON.stringify(parsed.title)}`
    );
  }
  if (pages.length > 1) {
    const ids = pages.map((p) => p.id).join(", ");
    throw new ToolError(
      "UpstreamError",
      `Multiple pages matched (${pages.length}) for display URL. Use pageId or a more specific URL. IDs: ${ids}`
    );
  }
  return { resolvedId: pages[0].id, firstResult: pages[0] };
}

export async function resolvePageIdFromArgs(
  args: Record<string, unknown> | undefined,
  baseUrl: string,
  pat: string,
  insecureTls: boolean,
  deps: ResolveDeps
): Promise<{ resolvedId: string; firstResult?: DisplayResultPage }> {
  const pageUrlArg = firstNonEmpty(args?.pageUrl);
  const pageIdArg = firstNonEmpty(args?.pageId);
  return resolvePageRef(pageUrlArg, pageIdArg, baseUrl, pat, insecureTls, deps);
}

export async function resolvePageIdFromCustomArgs(
  args: Record<string, unknown> | undefined,
  baseUrl: string,
  pat: string,
  insecureTls: boolean,
  pageUrlField: string,
  pageIdField: string,
  deps: ResolveDeps
): Promise<{ resolvedId: string; firstResult?: DisplayResultPage }> {
  const pageUrlArg = firstNonEmpty(args?.[pageUrlField]);
  const pageIdArg = firstNonEmpty(args?.[pageIdField]);
  return resolvePageRef(pageUrlArg, pageIdArg, baseUrl, pat, insecureTls, deps, pageIdField, pageUrlField);
}
