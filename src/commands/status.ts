import { Effect } from "effect"
import { Db } from "../services/Db"
import { ProcessManager, type ProcNode } from "../services/ProcessManager"
import { Console } from "../services/Console"
import { c } from "../log"
import { generateName } from "../names"
import { homedir } from "os"

function shortenProject(path: string): string {
  const home = homedir()
  if (path.startsWith(home)) return "~" + path.slice(home.length)
  return path
}

function truncateArgs(args: string, maxLen: number = 80): string {
  if (args.length <= maxLen) return args
  return args.slice(0, maxLen) + "..."
}

function printTree(
  print: (...args: string[]) => void,
  node: ProcNode,
  prefix: string = "",
  isLast: boolean = true,
  isRoot: boolean = true
) {
  const connector = isRoot ? "" : isLast ? "└─ " : "├─ "
  const pidStr = String(node.pid)
  const args = truncateArgs(node.args)
  print(c.dim(`  ${prefix}${connector}${pidStr} ${args}`))

  const childPrefix = isRoot ? "" : prefix + (isLast ? "   " : "│  ")
  node.children.forEach((child, i) => {
    printTree(print, child, childPrefix, i === node.children.length - 1, false)
  })
}

export const statusCommand: Effect.Effect<void, never, Db | ProcessManager | Console> =
  Effect.gen(function* () {
    const db = yield* Effect.service(Db)
    const pm = yield* Effect.service(ProcessManager)
    const con = yield* Effect.service(Console)

    const rows = yield* db.getRunningRuns()

    if (rows.length === 0) {
      con.print("No running Ralph processes.")
      return
    }

    // Mark dead ones as crashed
    for (const row of rows) {
      if (row.pid) {
        const alive = yield* pm.isAlive(row.pid)
        if (!alive) {
          yield* db.markCrashed(row.id)
        }
      }
    }

    const alive: typeof rows = []
    for (const row of rows) {
      if (!row.pid) {
        alive.push(row)
      } else {
        const isAlive = yield* pm.isAlive(row.pid)
        if (isAlive) alive.push(row)
      }
    }

    if (alive.length === 0) {
      con.print("No running Ralph processes.")
      return
    }

    // Display table
    const header = `${"Name".padEnd(18)}${"PID".padEnd(8)}${"Project".padEnd(25)}${"Iter".padEnd(6)}${"Uptime".padEnd(9)}${"Tmux".padEnd(13)}Session`
    con.print(c.bold(header))

    for (const row of alive) {
      const name = generateName(row.id).padEnd(18)
      const pid = String(row.pid ?? "?").padEnd(8)
      const project = shortenProject(row.project ?? "?").padEnd(25)
      const iter = String(row.iterations).padEnd(6)

      const startedAt = new Date(row.started_at + "Z")
      const uptimeMin = Math.round(
        (Date.now() - startedAt.getTime()) / 60000
      )
      const uptime = (
        uptimeMin >= 60
          ? `${Math.floor(uptimeMin / 60)}h${uptimeMin % 60}m`
          : `${uptimeMin}m`
      ).padEnd(9)

      const tmux = row.tmux_session
        ? `${row.tmux_session}:${row.tmux_window ?? "?"}.${row.tmux_pane ?? "?"}`
            .padEnd(13)
        : "-".padEnd(13)

      const session = row.session_id ? row.session_id.slice(0, 8) : "-"

      con.print(
        `${name}${pid}${project}${iter}${uptime}${tmux}${session}`
      )

      if (row.pid) {
        const tree = yield* pm.getTree(row.pid)
        if (tree) printTree(con.print, tree)
      }
    }
  })
