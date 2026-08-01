import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import Ajv2020 from "ajv/dist/2020.js";
import addFormatsModule from "ajv-formats";

const addFormats = addFormatsModule.default ?? addFormatsModule;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const packageRoot = path.resolve(__dirname, "..");
const toolsDir = path.join(packageRoot, "tools");

const EXPECTED_ANNOTATIONS = {
  add_confluence_page_labels: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  create_confluence_page: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  get_confluence_page: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  list_confluence_child_pages: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  list_confluence_page_attachments: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  list_confluence_pages: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  list_confluence_page_labels: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  move_confluence_page: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  remove_confluence_page_labels: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  update_confluence_page: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  upload_confluence_page_attachment: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
};

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function listToolDirs() {
  return fs
    .readdirSync(toolsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

test("tools directory contains exactly the expected 11 tool folders", () => {
  assert.deepEqual(listToolDirs(), Object.keys(EXPECTED_ANNOTATIONS).sort());
});

for (const dirName of listToolDirs()) {
  test(`tools/${dirName} descriptor is well-formed`, () => {
    const toolDir = path.join(toolsDir, dirName);
    for (const fileName of ["tool.json", "input.schema.json", "output.schema.json"]) {
      assert.ok(fs.existsSync(path.join(toolDir, fileName)), `${dirName}/${fileName} must exist`);
    }

    const toolJson = readJson(path.join(toolDir, "tool.json"));
    assert.equal(toolJson.name, dirName, `${dirName}/tool.json "name" must match folder name`);
    assert.equal(typeof toolJson.title, "string");
    assert.ok(toolJson.title.length > 0);
    assert.equal(typeof toolJson.description, "string");
    assert.ok(toolJson.description.length > 0);
    assert.deepEqual(toolJson.annotations, EXPECTED_ANNOTATIONS[dirName]);

    const inputSchema = readJson(path.join(toolDir, "input.schema.json"));
    const outputSchema = readJson(path.join(toolDir, "output.schema.json"));
    assert.equal(
      inputSchema.$id,
      `urn:mcp-confluence-file-based:schema:v2.0.0:tools:${dirName}:input`
    );
    assert.equal(
      outputSchema.$id,
      `urn:mcp-confluence-file-based:schema:v2.0.0:tools:${dirName}:output`
    );
    assert.equal(inputSchema.additionalProperties, false, `${dirName} input schema must set additionalProperties: false`);
    assert.equal(outputSchema.additionalProperties, false, `${dirName} output schema must set additionalProperties: false`);

    const ajv = new Ajv2020({ allErrors: false, strict: true, strictRequired: false });
    addFormats(ajv);
    assert.doesNotThrow(() => ajv.compile(inputSchema), `${dirName} input schema must compile with Ajv`);
    assert.doesNotThrow(() => ajv.compile(outputSchema), `${dirName} output schema must compile with Ajv`);
  });
}
