/**
 * Parses the JSON error payload from a tool error result's text content block.
 * Error results carry no structuredContent (see src/responses.ts#errorResult):
 * `{ content: [{ type: "text", text: "{\"error\":{...}}" }], isError: true }`.
 */
export function readErrorPayload(result) {
  return JSON.parse(result.content[0].text);
}
