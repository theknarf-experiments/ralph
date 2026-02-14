#!/usr/bin/env bun
/**
 * Ralph Wiggum loop — autonomous Claude Code iteration runner
 *
 * Run from any project directory with a PROMPT.md describing the task.
 */

import { program } from "commander";
import { runLoop } from "./src/run";
import { runStatus } from "./src/status";

program
  .name("ralph")
  .description("Autonomous Claude Code iteration runner")
  .version("0.1.0")
  .option("--hours <n>", "max runtime in hours", parseFloat, 8)
  .option("--prompt <file>", "prompt file", "PROMPT.md")
  .option("--check <script>", "acceptance script — exits 0 = Ralph stops")
  .option("--resume", "resume last session for first iteration, then fresh")
  .action(() => runLoop(program));

program
  .command("status")
  .description("Show all running Ralph processes")
  .action(runStatus);

await program.parseAsync();
