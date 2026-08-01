#!/usr/bin/env node
import { startServer, stopServer } from "./src/server-app.js";

// Give in-flight work (e.g. a body file being written to the cache) a chance to
// finish before we tear the process down.
const SHUTDOWN_TIMEOUT_MS = 2000;
// Conventional 128+SIGINT exit code, reused here to signal "forced, non-graceful exit"
// regardless of which signal triggered it.
const FORCE_EXIT_CODE = 130;

let shuttingDown = false;

function delay(ms: number): Promise<"timeout"> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve("timeout"), ms);
    timer.unref();
  });
}

async function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (shuttingDown) {
    console.error(`Received ${signal} again while shutting down; forcing immediate exit.`);
    process.exit(FORCE_EXIT_CODE);
    return;
  }
  shuttingDown = true;
  console.error(`Received ${signal}; shutting down gracefully (up to ${SHUTDOWN_TIMEOUT_MS}ms)...`);

  const stopped = stopServer()
    .then(() => "stopped" as const)
    .catch((err: unknown) => {
      console.error("Error while stopping server:", err);
      return "stopped" as const;
    });

  const outcome = await Promise.race([stopped, delay(SHUTDOWN_TIMEOUT_MS)]);
  if (outcome === "timeout") {
    console.error(`Graceful shutdown timed out after ${SHUTDOWN_TIMEOUT_MS}ms; exiting anyway.`);
  } else {
    console.error("Shutdown complete.");
  }
  process.exit(0);
}

process.on("SIGINT", () => {
  void shutdown("SIGINT");
});
process.on("SIGTERM", () => {
  void shutdown("SIGTERM");
});

startServer().catch((err: unknown) => {
  console.error("Fatal error in main():", err);
  process.exit(1);
});
