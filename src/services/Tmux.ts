import { Effect, Layer, ServiceMap } from "effect"
import { spawn } from "bun"

export interface TmuxInfo {
  sessionId: string // e.g. "$0" — stable for server lifetime
  windowId: string  // e.g. "@1"
  paneId: string    // e.g. "%5"
}

export class Tmux extends ServiceMap.Service<
  Tmux,
  {
    readonly getInfo: () => Effect.Effect<TmuxInfo | null>
    readonly sendKeys: (target: string, cmd: string) => Effect.Effect<void>
    readonly paneExists: (target: string) => Effect.Effect<boolean>
  }
>()("Tmux") {}

export const TmuxLive = Layer.succeed(Tmux)({
  getInfo: () =>
    Effect.promise(async () => {
      if (!process.env.TMUX) return null
      const envPane = process.env.TMUX_PANE
      try {
        const cmd = ["tmux", "display-message"]
        if (envPane) cmd.push("-t", envPane)
        cmd.push("-p", "#{session_id}:#{window_id}.#{pane_id}")
        const proc = spawn({
          cmd,
          stdout: "pipe",
          stderr: "pipe",
        })
        const output = (await new Response(proc.stdout).text()).trim()
        const code = await proc.exited
        if (code !== 0) return null
        const match = output.match(/^(\$\d+):(@\d+)\.(%.+)$/)
        if (!match || !match[1] || !match[2] || !match[3]) return null
        return { sessionId: match[1], windowId: match[2], paneId: match[3] }
      } catch {
        return null
      }
    }),

  sendKeys: (target, cmd) =>
    Effect.sync(() => {
      Bun.spawnSync({
        cmd: ["tmux", "send-keys", "-t", target, cmd, "Enter"],
      })
    }),

  paneExists: (target) =>
    Effect.sync(() => {
      const check = Bun.spawnSync({
        cmd: ["tmux", "display-message", "-t", target, "-p", ""],
      })
      return check.exitCode === 0
    }),
})
