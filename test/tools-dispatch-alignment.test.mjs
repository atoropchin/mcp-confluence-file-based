import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { TOOL_HANDLERS } from "../dist/src/handlers/dispatch.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const packageRoot = path.resolve(__dirname, "..");
const toolsDir = path.join(packageRoot, "tools");

function readDescriptorNames() {
  return fs
    .readdirSync(toolsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
    .map((dirName) => {
      const toolJsonPath = path.join(toolsDir, dirName, "tool.json");
      const parsed = JSON.parse(fs.readFileSync(toolJsonPath, "utf8"));
      assert.equal(typeof parsed.name, "string", `${dirName}/tool.json must contain a string 'name'`);
      assert.equal(parsed.name, dirName, `${dirName}/tool.json "name" must match its folder name`);
      return parsed.name;
    })
    .sort();
}

test("tools/*/tool.json descriptors exactly match dispatch handlers", () => {
  const descriptorNames = readDescriptorNames();
  const handlerNames = Object.keys(TOOL_HANDLERS).sort();

  assert.deepEqual(
    descriptorNames,
    handlerNames,
    "Mismatch between tools descriptors and dispatch handlers"
  );
});
