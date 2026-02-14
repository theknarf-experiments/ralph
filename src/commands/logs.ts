import { Effect } from "effect"
import { Db, type EventRow } from "../services/Db"
import { Console } from "../services/Console"
import { AmbiguousName, RunNotFound } from "../errors"
import { c } from "../log"
import { homedir } from "os"

function colorForType(type: string): (s: string) => string {
  switch (type) {
    case "edit":
    case "write":
      return c.yellow
    case "bash":
      return c.magenta
    case "grep":
      return c.cyan
    case "task":
      return c.boldCyan
    case "test_pass":
    case "build_ok":
    case "check_pass":
      return c.green
    case "test_fail":
    case "build_fail":
    case "check_fail":
      return c.boldRed
    case "text":
    case "read":
    case "glob":
      return c.dim
    default:
      return c.bold
  }
}

function shortenProject(path: string): string {
  const home = homedir()
  if (path.startsWith(home)) return "~" + path.slice(home.length)
  return path
}

function printEvent(print: (...args: string[]) => void, event: EventRow) {
  const time = event.timestamp.split(" ")[1] ?? event.timestamp
  const color = colorForType(event.type)
  const type = color(event.type.padEnd(16))
  const detail = event.detail ?? ""
  print(`${c.dim(time)}  ${type} ${detail}`)
}

export const logsCommand = (
  name: string | undefined,
  follow: boolean
): Effect.Effect<void, RunNotFound | AmbiguousName, Db | Console> =>
  Effect.gen(function* () {
    const db = yield* Effect.service(Db)
    const con = yield* Effect.service(Console)

    const match = yield* db.findRunByName(name)
    if (!match) {
      return yield* Effect.fail(
        new RunNotFound({ name: name ?? undefined })
      )
    }

    const { row, name: fullName } = match

    // Header
    const project = row.project ? shortenProject(row.project) : "?"
    con.print(c.bold(`=== ${fullName} (run #${row.id}) ===`))
    con.print(
      `${c.dim("Status:")} ${row.status}  ${c.dim("PID:")} ${row.pid ?? "?"}  ${c.dim("Project:")} ${project}`
    )
    con.print(
      `${c.dim("Started:")} ${row.started_at}  ${c.dim("Iterations:")} ${row.iterations}`
    )
    con.print("")

    // Show existing events
    const events = yield* db.getEvents(row.id)
    events.forEach((e) => printEvent(con.print, e))

    if (!follow) return

    // Follow mode — poll for new events
    let lastId = events.length > 0 ? events[events.length - 1]!.id : 0

    while (true) {
      yield* Effect.sleep("1 seconds")

      const newEvents = yield* db.getEventsSince(row.id, lastId)
      newEvents.forEach((event) => {
        printEvent(con.print, event)
        lastId = event.id
      })

      // Stop following when run ends
      const status = yield* db.getRunStatus(row.id)
      if (status !== "running") {
        con.print(
          c.dim(`\n--- ${fullName} ${status ?? "ended"} ---`)
        )
        break
      }
    }
  })
