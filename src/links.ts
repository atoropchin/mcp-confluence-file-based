/** Absolute Confluence UI URL for a page: prefer the REST `_links.webui` path, else fall back to viewpage.action. */
export function buildPageUiUrl(baseUrl: string, webui: string, pageId: string): string {
  const trimmedWebui = String(webui ?? "").trim();
  if (trimmedWebui) return `${baseUrl}${trimmedWebui}`;
  return `${baseUrl}/pages/viewpage.action?pageId=${pageId}`;
}
