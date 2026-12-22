#!/usr/bin/env node
/**
 * Entry point of the `ezxlabs-mcp` command.
 *
 * @module
 */

import { main } from "./main.ts";

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  },
);
