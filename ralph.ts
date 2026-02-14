#!/usr/bin/env bun
/**
 * Ralph Wiggum loop — autonomous Claude Code iteration runner
 *
 * Run from any project directory with a PROMPT.md describing the task.
 */

import { program } from "commander"
import { Effect, Layer, Scope } from "effect"
import { DbLive, Db } from "./src/services/Db"
import { ProcessManagerLive, ProcessManager } from "./src/services/ProcessManager"
import { TmuxLive, Tmux } from "./src/services/Tmux"
import { ConsoleLive, Console } from "./src/services/Console"
import { runCommand } from "./src/commands/run"
import { statusCommand } from "./src/commands/status"
import { stopCommand } from "./src/commands/stop"
import { restartCommand } from "./src/commands/restart"
import { logsCommand } from "./src/commands/logs"

const AppLayer = Layer.mergeAll(DbLive, ProcessManagerLive, TmuxLive, ConsoleLive)

async function run(
  effect: Effect.Effect<void, any, Db | ProcessManager | Tmux | Console | Scope.Scope>
) {
  await Effect.runPromise(
    effect.pipe(
      Effect.catchTags({
        RunNotFound: (e: { name?: string }) =>
          Effect.gen(function* () {
            const con = yield* Effect.service(Console)
            con.error(
              e.name
                ? `No running process matching '${e.name}'`
                : "No runs found"
            )
            process.exitCode = 1
          }),
        AmbiguousName: (e: { name: string; matches: string[] }) =>
          Effect.gen(function* () {
            const con = yield* Effect.service(Console)
            con.error(
              `Ambiguous name '${e.name}', matches: ${e.matches.join(", ")}`
            )
            process.exitCode = 1
          }),
        InvalidPrompt: (e: { reason: string }) =>
          Effect.gen(function* () {
            const con = yield* Effect.service(Console)
            con.error(`Error: ${e.reason}`)
            process.exitCode = 1
          }),
        ProcessNotRecorded: (e: { name: string }) =>
          Effect.gen(function* () {
            const con = yield* Effect.service(Console)
            con.error(`No PID recorded for ${e.name}`)
            process.exitCode = 1
          }),
        TmuxPaneGone: (e: { target: string; cmd: string }) =>
          Effect.gen(function* () {
            const con = yield* Effect.service(Console)
            con.error(`Tmux pane ${e.target} no longer exists`)
            con.print(`Run manually:\n  ${e.cmd}`)
            process.exitCode = 1
          }),
      }),
      Effect.scoped,
      Effect.provide(AppLayer)
    )
  )
}

program
  .name("ralph")
  .description("Autonomous Claude Code iteration runner")
  .version("0.1.0")
  .option("--hours <n>", "max runtime in hours", parseFloat, 8)
  .option("--prompt <file>", "prompt file", "PROMPT.md")
  .option("--check <script>", "acceptance script — exits 0 = Ralph stops")
  .option("--resume", "resume last session for first iteration, then fresh")
  .action(() => run(runCommand(program.opts())))

program
  .command("status")
  .description("Show all running Ralph processes")
  .action(() => run(statusCommand))

program
  .command("stop <name>")
  .description("Stop a running Ralph process by name")
  .action((name: string) => run(stopCommand(name)))

program
  .command("restart <name>")
  .description("Stop and restart a Ralph process in its original tmux pane")
  .action((name: string) => run(restartCommand(name)))

program
  .command("log [name]")
  .description("Show event log for a Ralph run")
  .option("-f, --follow", "follow new events in real time")
  .action((name: string | undefined, opts: { follow?: boolean }) =>
    run(logsCommand(name, opts.follow ?? false))
  )

await program.parseAsync()
