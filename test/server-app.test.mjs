import test from "node:test";
import assert from "node:assert/strict";

// Regression coverage: importing server-app.js must never throw, even when no
// CONFLUENCE_* env vars are set and even in a fresh module registry (this file runs
// in its own node --test worker, so this is a genuinely first-time import). Only
// createApp()/startServer() are allowed to fail, and only for a real problem
// (e.g. a missing tools directory), not merely because the module was loaded.
test("server-app module import does not throw without CONFLUENCE_* env vars", async () => {
  const confluenceEnvKeys = Object.keys(process.env).filter((key) => key.startsWith("CONFLUENCE_"));
  const saved = {};
  for (const key of confluenceEnvKeys) {
    saved[key] = process.env[key];
    delete process.env[key];
  }

  try {
    const mod = await import("../dist/src/server-app.js");
    assert.equal(typeof mod.createApp, "function");
    assert.equal(typeof mod.startServer, "function");
    assert.equal(typeof mod.stopServer, "function");
  } finally {
    for (const key of confluenceEnvKeys) process.env[key] = saved[key];
  }
});
