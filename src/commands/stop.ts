import { Effect } from "effect"
import { Db } from "../services/Db"
import { ProcessManager } from "../services/ProcessManager"
import { Console } from "../services/Console"
import { AmbiguousName, RunNotFound, ProcessNotRecorded } from "../errors"

export const stopCommand = (
  name: string
): Effect.Effect<
  void,
  RunNotFound | AmbiguousName | ProcessNotRecorded,
  Db | ProcessManager | Console
> =>
  Effect.gen(function* () {
    const db = yield* Effect.service(Db)
    const pm = yield* Effect.service(ProcessManager)
    const con = yield* Effect.service(Console)

    const match = yield* db.findRunByName(name, "running")
    if (!match) {
      return yield* Effect.fail(new RunNotFound({ name }))
    }

    const { row, name: fullName } = match

    if (!row.pid) {
      return yield* Effect.fail(new ProcessNotRecorded({ name: fullName }))
    }

    con.print(`Stopping ${fullName} (PID ${row.pid})...`)

    const alive = yield* pm.isAlive(row.pid)
    if (!alive) {
      con.print("Process already dead, updating DB")
      yield* db.markCrashed(row.id)
      return
    }

    yield* pm.kill(row.pid, "SIGTERM")

    const died = yield* pm.waitForDeath(row.pid)
    if (!died) {
      con.print("Process didn't exit, sending SIGKILL")
      yield* pm.kill(row.pid, 9)
      yield* Effect.sleep("500 millis")
    }

    con.print(`Stopped ${fullName}`)
  })
