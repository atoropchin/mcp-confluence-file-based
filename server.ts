#!/usr/bin/env node
import { startServer, stopServer } from "./src/server-app.js";

function shutdown(): void {
  stopServer().catch(() => {});
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

startServer().catch((err: unknown) => {
  // eslint-disable-next-line no-console
  console.error("Fatal error in main():", err);
  process.exit(1);
});
