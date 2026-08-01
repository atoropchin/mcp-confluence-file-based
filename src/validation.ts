import { createRequire } from "node:module";
import { Ajv2020 } from "ajv/dist/2020.js";
import type { Ajv, ErrorObject, ValidateFunction } from "ajv";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import type { ToolDescriptor } from "./tools.js";

// ajv-formats only ships a CJS default export; import via createRequire to avoid
// ESM/CJS default-interop typing issues under NodeNext + verbatimModuleSyntax.
const require = createRequire(import.meta.url);
const addFormats = require("ajv-formats") as (ajv: Ajv) => Ajv;

export interface ToolValidatorPair {
  validateInput: ValidateFunction;
  validateOutput: ValidateFunction;
}

export type ToolValidators = Map<string, ToolValidatorPair>;

export function compileToolValidators(descriptors: ToolDescriptor[]): ToolValidators {
  const ajv = new Ajv2020({
    allErrors: false,
    strict: true,
    // The pageId/pageUrl-style "anyOf: [{required: ["pageId"]}, {required: ["pageUrl"]}]" pattern
    // references sibling "properties" declared on the parent schema, not inside each anyOf branch.
    // That is valid JSON Schema but trips ajv's "strictRequired" heuristic; every other strict-mode
    // check (unknown keywords, unknown formats, etc.) stays enabled.
    strictRequired: false,
  });
  addFormats(ajv);

  const validators: ToolValidators = new Map();
  try {
    for (const descriptor of descriptors) {
      const validateInput = ajv.compile(descriptor.inputSchema);
      const validateOutput = ajv.compile(descriptor.outputSchema);
      validators.set(descriptor.name, { validateInput, validateOutput });
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new McpError(ErrorCode.InternalError, `Failed to compile tool JSON schemas: ${msg}`);
  }
  return validators;
}

/** Short, human-readable message for the first Ajv error: JSON pointer path + reason. */
export function formatAjvErrors(errors: ErrorObject[] | null | undefined): string {
  const first = errors?.[0];
  if (!first) return "invalid arguments";

  const params = first.params as Record<string, unknown> | undefined;
  const missingProperty = params && typeof params.missingProperty === "string" ? params.missingProperty : "";
  if (missingProperty) {
    const base = first.instancePath && first.instancePath.length > 0 ? first.instancePath : "";
    return `${base}/${missingProperty}: is required`;
  }

  const additionalProperty =
    params && typeof params.additionalProperty === "string" ? params.additionalProperty : "";
  if (additionalProperty) {
    const base = first.instancePath && first.instancePath.length > 0 ? first.instancePath : "";
    return `${base}/${additionalProperty}: is not a recognized property`;
  }

  const pointer = first.instancePath && first.instancePath.length > 0 ? first.instancePath : "/";
  return `${pointer}: ${first.message ?? "is invalid"}`;
}
