import { Effect, Layer, ServiceMap } from "effect"

export interface ProcNode {
  pid: number
  args: string
  children: ProcNode[]
}

export class ProcessManager extends ServiceMap.Service<
  ProcessManager,
  {
    readonly isAlive: (pid: number) => Effect.Effect<boolean>
    readonly kill: (
      pid: number,
      signal?: NodeJS.Signals | number
    ) => Effect.Effect<void>
    readonly waitForDeath: (pid: number) => Effect.Effect<boolean>
    readonly getTree: (pid: number) => Effect.Effect<ProcNode | null>
  }
>()("ProcessManager") {}

function getProcessTree(rootPid: number): ProcNode | null {
  try {
    const result = Bun.spawnSync({
      cmd: ["ps", "-e", "-o", "pid=", "-o", "ppid=", "-o", "args="],
      stdout: "pipe",
      stderr: "pipe",
    })
    const output = new TextDecoder().decode(result.stdout).trim()
    if (!output) return null

    const info = new Map<number, { ppid: number; args: string }>()
    const childMap = new Map<number, number[]>()

    for (const line of output.split("\n")) {
      const m = line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/)
      if (!m || !m[1] || !m[2] || !m[3]) continue
      const pid = parseInt(m[1])
      const ppid = parseInt(m[2])
      const args = m[3].trim()
      if (args.startsWith("[") && args.endsWith("]")) continue
      info.set(pid, { ppid, args })
      if (!childMap.has(ppid)) childMap.set(ppid, [])
      childMap.get(ppid)!.push(pid)
    }

    if (!info.has(rootPid)) return null

    function build(pid: number): ProcNode {
      const children = (childMap.get(pid) ?? [])
        .filter((childPid) => info.has(childPid))
        .map((childPid) => build(childPid))
      return { pid, args: info.get(pid)!.args, children }
    }

    return build(rootPid)
  } catch {
    return null
  }
}

export const ProcessManagerLive = Layer.succeed(ProcessManager)({
  isAlive: (pid) =>
    Effect.sync(() => {
      try {
        process.kill(pid, 0)
        return true
      } catch {
        return false
      }
    }),

  kill: (pid, signal) =>
    Effect.sync(() => {
      process.kill(pid, signal ?? "SIGTERM")
    }),

  waitForDeath: (pid) =>
    Effect.gen(function* () {
      for (let i = 0; i < 50; i++) {
        try {
          process.kill(pid, 0)
        } catch {
          return true
        }
        yield* Effect.sleep("100 millis")
      }
      return false
    }),

  getTree: (pid) => Effect.sync(() => getProcessTree(pid)),
})
