#!/usr/bin/env node
import { startStdioMcpServer } from "./server.js";

const allowedOutputPaths: string[] = [];
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === "--allow-output" && argv[i + 1]) {
    allowedOutputPaths.push(argv[++i]!);
  }
}

startStdioMcpServer(
  allowedOutputPaths.length > 0 ? { allowedOutputPaths } : {},
).catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  process.stderr.write(`shilp-mcp fatal error: ${message}\n`);
  process.exit(1);
});
