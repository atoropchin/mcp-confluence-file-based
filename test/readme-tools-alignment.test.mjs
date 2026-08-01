import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const packageRoot = path.resolve(__dirname, "..");
const readmePaths = [
  path.join(packageRoot, "README.md"),
  path.join(packageRoot, "docs", "README.ru.md"),
  path.join(packageRoot, "docs", "README.es.md"),
  path.join(packageRoot, "docs", "README.zh.md"),
];
const toolsDir = path.join(packageRoot, "tools");

function extractReadmeTools(readmeText) {
  const sectionMatch = readmeText.match(
    /## (?:Tools|Инструменты|Herramientas|工具)([\s\S]*?)(?:\n## |\n$)/
  );
  assert.ok(sectionMatch, "README must contain tools section");
  const section = sectionMatch[1];
  const names = [];
  const re = /(?:^|\|)\s*`([^`]+)`\s*(?:\||$)/gm;
  let m;
  while ((m = re.exec(section)) !== null) {
    names.push(m[1]);
  }
  return names;
}

function readDescriptorTools(dir) {
  const dirNames = fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  return dirNames.map((dirName) => {
    const raw = fs.readFileSync(path.join(dir, dirName, "tool.json"), "utf8");
    const parsed = JSON.parse(raw);
    assert.equal(typeof parsed.name, "string", `${dirName}/tool.json must have string 'name'`);
    return parsed.name;
  });
}

// Sections must exist in every README translation in this order. All four
// READMEs share the same structure: intro, Example Workflow, Tools, Quick
// Start (with ENV / npx / local-run subsections), Security, Documentation.
const sectionOrderMatchers = [
  /##\s+(Example Workflow|Пример работы|Flujo de ejemplo|示例工作流)/,
  /##\s+(Tools|Инструменты|Herramientas|工具)/,
  /##\s+(Quick Start|Быстрый старт|Inicio rápido|快速开始)/,
  /###\s+(Runtime Configuration \(ENV\)|Configuración en tiempo de ejecución \(ENV\)|运行时配置 \(ENV\))/,
  /###\s+(npx \(recommended\)|npx \(рекомендуется\)|npx \(recomendado\)|npx（推荐）)/,
  /###\s+(Local run from sources|Локальный запуск из исходников|Ejecución local desde fuentes|从源码本地运行)/,
  /##\s+(Security Considerations|Безопасность|Consideraciones de seguridad|安全注意事项)/,
  /##\s+(Documentation|Документация|Documentación|文档)/,
];

test("README tool lists match tools JSON descriptors", () => {
  const descriptorTools = readDescriptorTools(toolsDir).sort();
  for (const readmePath of readmePaths) {
    const readmeText = fs.readFileSync(readmePath, "utf8");
    const readmeTools = extractReadmeTools(readmeText).sort();
    assert.deepEqual(
      readmeTools,
      descriptorTools,
      `${path.relative(packageRoot, readmePath)} tools table must exactly match tools/*.json descriptors`
    );
  }
});

test("README translations keep aligned section structure", () => {
  for (const readmePath of readmePaths) {
    const readmeText = fs.readFileSync(readmePath, "utf8");
    let lastIndex = -1;
    for (const matcher of sectionOrderMatchers) {
      const match = matcher.exec(readmeText);
      assert.ok(match, `${path.relative(packageRoot, readmePath)} is missing section: ${matcher}`);
      const index = match.index;
      assert.ok(
        index > lastIndex,
        `${path.relative(packageRoot, readmePath)} section order mismatch at: ${matcher}`
      );
      lastIndex = index;
    }
  }
});
