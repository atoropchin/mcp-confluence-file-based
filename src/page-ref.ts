import { URL as NodeURL } from "node:url";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { firstNonEmpty } from "./env.js";
import { errorContent } from "./responses.js";
import type { ToolResult } from "./types.js";

export type ParsedPageRef =
  | { kind: "id"; pageId: string }
  | { kind: "display"; spaceKey: string; title: string }
  | null;

interface DisplayResultPage {
  id: string;
}

interface ResolveDeps {
  fetchPageJsonByDisplay: (
    baseUrl: string,
    spaceKey: string,
    title: string,
    pat: string,
    insecureTls: boolean
  ) => Promise<{ status: number; text: string; results: unknown[] }>;
}

function sameOrigin(a: string, b: string): boolean {
  return new NodeURL(a).origin.toLowerCase() === new NodeURL(b).origin.toLowerCase();
}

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
    throw new Error(msg.startsWith("pageUrl") ? msg : `Invalid pageUrl: ${msg}`);
  }

  const sp = new NodeURL(`http://x${search}`).searchParams;
  const fromQuery = firstNonEmpty(sp.get("pageId"));
  if (fromQuery) return { kind: "id", pageId: fromQuery };

  const displayPatterns = [
    /\/display\/([^/]+)\/(.+)$/,
    /\/wiki\/display\/([^/]+)\/(.+)$/,
  ];
  for (const re of displayPatterns) {
    const m = pathname.match(re);
    if (!m) continue;
    const spaceKey = decodeURIComponent(m[1].replace(/\+/g, " ")).trim();
    const title = decodeURIComponent(m[2].replace(/\+/g, " ")).trim();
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
  fallbackId: string,
  baseUrl: string,
  pat: string,
  insecureTls: boolean,
  deps: ResolveDeps
): Promise<{ resolvedId: string | null; earlyReturn: ToolResult | null; firstResult?: DisplayResultPage }> {
  let resolvedId = fallbackId;

  if (pageUrlArg) {
    const parsed = parseConfluencePageRef(pageUrlArg, baseUrl);
    if (!parsed) {
      return {
        resolvedId: null,
        earlyReturn: errorContent(
          "Could not parse pageUrl. Use a full URL or path like /display/SPACEKEY/Page+Title, " +
            "or include pageId= in the query string."
        ),
      };
    }

    if (parsed.kind === "id") {
      resolvedId = parsed.pageId;
    } else {
      const { status, text, results } = await deps.fetchPageJsonByDisplay(
        baseUrl,
        parsed.spaceKey,
        parsed.title,
        pat,
        insecureTls
      );
      if (status !== 200) {
        return {
          resolvedId: null,
          earlyReturn: errorContent(`Error resolving display URL: HTTP ${status}\n\n${text}`),
        };
      }
      const pages = results.filter((r): r is DisplayResultPage => Boolean(r && typeof r === "object" && "id" in r));
      if (pages.length === 0) {
        return {
          resolvedId: null,
          earlyReturn: errorContent(
            `No page found for spaceKey=${parsed.spaceKey} title=${JSON.stringify(parsed.title)}`
          ),
        };
      }
      if (pages.length > 1) {
        const ids = pages.map((p) => p.id).join(", ");
        return {
          resolvedId: null,
          earlyReturn: errorContent(
            `Multiple pages matched (${pages.length}) for display URL. ` +
              `Use pageId or a more specific URL. IDs: ${ids}`
          ),
        };
      }
      resolvedId = pages[0].id;
      return { resolvedId, earlyReturn: null, firstResult: pages[0] };
    }
  }

  if (!resolvedId) {
    throw new McpError(
      ErrorCode.InvalidParams,
      "pageId is required (pass pageId, pageUrl, or set CONFLUENCE_DEFAULT_PAGE_ID env var)"
    );
  }

  return { resolvedId, earlyReturn: null };
}

export async function resolvePageIdFromArgs(
  args: Record<string, unknown> | undefined,
  baseUrl: string,
  pat: string,
  insecureTls: boolean,
  defaultPageId: string,
  deps: ResolveDeps
): Promise<{ resolvedId: string | null; earlyReturn: ToolResult | null; firstResult?: DisplayResultPage }> {
  const pageUrlArg = firstNonEmpty(args?.pageUrl);
  const fallbackId = firstNonEmpty(args?.pageId, defaultPageId);
  return resolvePageRef(pageUrlArg, fallbackId, baseUrl, pat, insecureTls, deps);
}

export async function resolvePageIdFromCustomArgs(
  args: Record<string, unknown> | undefined,
  baseUrl: string,
  pat: string,
  insecureTls: boolean,
  defaultPageId: string,
  pageUrlField: string,
  pageIdField: string,
  useDefaultPageId = false,
  deps?: ResolveDeps
): Promise<{ resolvedId: string | null; earlyReturn: ToolResult | null; firstResult?: DisplayResultPage }> {
  if (!deps) {
    throw new McpError(ErrorCode.InternalError, "resolvePageIdFromCustomArgs requires deps");
  }
  const pageUrlArg = firstNonEmpty(args?.[pageUrlField]);
  const fallbackId = useDefaultPageId
    ? firstNonEmpty(args?.[pageIdField], defaultPageId)
    : firstNonEmpty(args?.[pageIdField]);
  return resolvePageRef(pageUrlArg, fallbackId, baseUrl, pat, insecureTls, deps);
}
