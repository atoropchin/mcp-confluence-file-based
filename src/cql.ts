import { ToolError } from "./tool-error.js";

const MAX_CQL_STRING_LENGTH = 255;

function hasControlCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f) return true;
  }
  return false;
}

/**
 * Escapes a user-supplied string for safe use inside a double-quoted CQL literal (D6):
 * rejects control characters and overlong values, then escapes `\` before `"`. The caller
 * must not concatenate any other user input into the CQL string outside this function.
 */
export function escapeCqlString(value: string, fieldName: string): string {
  const s = String(value ?? "");
  if (hasControlCharacter(s)) {
    throw new ToolError("InvalidParams", `${fieldName} must not contain control characters`);
  }
  if (s.length > MAX_CQL_STRING_LENGTH) {
    throw new ToolError("InvalidParams", `${fieldName} must be at most ${MAX_CQL_STRING_LENGTH} characters`);
  }
  const escaped = s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  return `"${escaped}"`;
}

/**
 * Converts a validated ISO 8601 datetime (with mandatory timezone, see dates.ts) into the CQL
 * literal used for `lastmodified`/`created` bounds.
 *
 * ACTIVE MODE (base, per research/plan 03): pass the ISO string through unchanged, quoted.
 * This is what is wired into buildListPagesCql below.
 *
 * Risk R2 (unverified): some Confluence Server/DC CQL parsers reject full ISO 8601 strings and
 * only accept "yyyy-MM-dd HH:mm" in the account timezone. This has NOT been confirmed against a
 * real instance in this change. Do not switch to the fallback below without running the manual
 * verification described in plan 03's acceptance criteria; see the implementation report for the
 * current verification status.
 */
export function toCqlDateTime(isoString: string): string {
  return `"${isoString}"`;
}

/**
 * Fallback CQL datetime literal (R2, NOT currently wired into buildListPagesCql): converts the
 * moment to UTC and formats it as "yyyy-MM-dd HH:mm" (minute precision), which is what some
 * Confluence Server/DC CQL parsers require instead of full ISO 8601. Kept here and unit-tested so
 * it is ready to swap in if manual verification against a real instance shows the active mode is
 * rejected; switching modes without that verification is out of scope for this change.
 */
export function toCqlDateTimeUtcFallback(isoString: string): string {
  const d = new Date(isoString);
  const pad = (n: number) => String(n).padStart(2, "0");
  const formatted =
    `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ` +
    `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
  return `"${formatted}"`;
}

export interface ListPagesCqlArgs {
  spaceKey: string;
  type?: string;
  modifiedFrom?: string;
  modifiedTo?: string;
  createdFrom?: string;
  createdTo?: string;
  titleContains?: string;
  label?: string;
  parentId?: string;
  ancestorId?: string;
}

/**
 * Builds the server-side CQL query for list_confluence_pages in a fixed, deterministic clause
 * order (type, space, lastmodified bounds, created bounds, title, label, parent/ancestor).
 * `parentId`/`ancestorId` are only accepted after the input schema's `^[0-9]+$` pattern check, so
 * they are inserted unquoted; every other user-controlled string goes through escapeCqlString.
 */
export function buildListPagesCql(args: ListPagesCqlArgs): string {
  const type = args.type === "blogpost" ? "blogpost" : "page";
  const clauses: string[] = [`type = ${type}`, `space = ${escapeCqlString(args.spaceKey, "spaceKey")}`];

  if (args.modifiedFrom) clauses.push(`lastmodified >= ${toCqlDateTime(args.modifiedFrom)}`);
  if (args.modifiedTo) clauses.push(`lastmodified < ${toCqlDateTime(args.modifiedTo)}`);
  if (args.createdFrom) clauses.push(`created >= ${toCqlDateTime(args.createdFrom)}`);
  if (args.createdTo) clauses.push(`created < ${toCqlDateTime(args.createdTo)}`);
  if (args.titleContains) clauses.push(`title ~ ${escapeCqlString(args.titleContains, "titleContains")}`);
  if (args.label) clauses.push(`label = ${escapeCqlString(args.label, "label")}`);
  if (args.parentId) {
    clauses.push(`parent = ${args.parentId}`);
  } else if (args.ancestorId) {
    clauses.push(`ancestor = ${args.ancestorId}`);
  }

  return clauses.join(" AND ");
}
