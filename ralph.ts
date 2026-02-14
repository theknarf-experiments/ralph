#!/usr/bin/env bun
/**
 * Ralph Wiggum loop — autonomous Claude Code iteration runner
 *
 * Run from any project directory with a PROMPT.md describing the task.
 */

import { program } from "commander";
import { runLoop } from "./src/run";
import { runStatus } from "./src/status";
import { runStop } from "./src/stop";
import { runRestart } from "./src/restart";
import { runLogs } from "./src/logs";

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

program
  .command("stop <name>")
  .description("Stop a running Ralph process by name")
  .action(runStop);

program
  .command("restart <name>")
  .description("Stop and restart a Ralph process in its original tmux pane")
  .action(runRestart);

program
  .command("log [name]")
  .description("Show event log for a Ralph run")
  .option("-f, --follow", "follow new events in real time")
  .action(runLogs);

await program.parseAsync();
