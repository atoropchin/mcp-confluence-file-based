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
  return fs.readdirSync(toolsDir)
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((fileName) => {
      const fullPath = path.join(toolsDir, fileName);
      const parsed = JSON.parse(fs.readFileSync(fullPath, "utf8"));
      assert.equal(typeof parsed.name, "string", `Tool descriptor ${fileName} must contain a string 'name'`);
      return parsed.name;
    })
    .sort();
}

test("tools/*.json descriptors exactly match dispatch handlers", () => {
  const descriptorNames = readDescriptorNames();
  const handlerNames = Object.keys(TOOL_HANDLERS).sort();

  assert.deepEqual(
    descriptorNames,
    handlerNames,
    "Mismatch between tools descriptors and dispatch handlers"
  );
});
