import { Effect } from "effect"
import { resolve } from "path"
import { Db } from "../services/Db"
import { ProcessManager } from "../services/ProcessManager"
import { Tmux } from "../services/Tmux"
import { Console } from "../services/Console"
import {
  AmbiguousName,
  RunNotFound,
  TmuxPaneGone,
} from "../errors"

export const restartCommand = (
  name: string
): Effect.Effect<
  void,
  RunNotFound | AmbiguousName | TmuxPaneGone,
  Db | ProcessManager | Tmux | Console
> =>
  Effect.gen(function* () {
    const db = yield* Effect.service(Db)
    const pm = yield* Effect.service(ProcessManager)
    const tmux = yield* Effect.service(Tmux)
    const con = yield* Effect.service(Console)

    // Try running first, then any status
    const match =
      (yield* db.findRunByName(name, "running")) ??
      (yield* db.findRunByName(name))
    if (!match) {
      return yield* Effect.fail(new RunNotFound({ name }))
    }

    const { row, name: fullName } = match
    const ralphScript = resolve(process.argv[1]!)

    // Kill existing process
    if (row.pid) {
      const alive = yield* pm.isAlive(row.pid)
      if (alive) {
        con.print(`Stopping ${fullName} (PID ${row.pid})...`)
        yield* pm.kill(row.pid, "SIGTERM")

        const died = yield* pm.waitForDeath(row.pid)
        if (!died) {
          yield* pm.kill(row.pid, 9)
          yield* Effect.sleep("500 millis")
        }
      }
    }

    // Build restart command
    const parts = [`bun "${ralphScript}" --resume`]
    if (row.hours !== 8) parts.push(`--hours ${row.hours}`)
    if (row.prompt_file !== "PROMPT.md")
      parts.push(`--prompt "${row.prompt_file}"`)
    const cmd = parts.join(" ")

    if (row.tmux_session !== null) {
      const target = `${row.tmux_session}:${row.tmux_window}.${row.tmux_pane}`

      const exists = yield* tmux.paneExists(target)
      if (!exists) {
        return yield* Effect.fail(new TmuxPaneGone({ target, cmd: `cd "${row.project}" && ${cmd}` }))
      }

      yield* tmux.sendKeys(target, `cd "${row.project}" && ${cmd}`)
      con.print(`Restarted ${fullName} in tmux ${target}`)
    } else {
      con.print(
        `No tmux pane recorded. Run manually:\n  cd "${row.project}" && ${cmd}`
      )
    }
  })
