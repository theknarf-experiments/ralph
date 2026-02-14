import { describe, test, expect } from "bun:test"
import { Effect, Layer } from "effect"
import { restartCommand } from "../../src/commands/restart"
import {
  mockDb,
  mockPm,
  mockTmux,
  captureOutput,
  runExit,
  makeRunRow,
} from "../helpers"

function layer(
  dbOverrides: Record<string, unknown> = {},
  pmOverrides: Record<string, unknown> = {},
  tmuxOverrides: Record<string, unknown> = {}
) {
  return Layer.mergeAll(
    mockDb(dbOverrides),
    mockPm(pmOverrides),
    mockTmux(tmuxOverrides)
  )
}

describe("restartCommand", () => {
  test("run not found fails with RunNotFound", async () => {
    const exit = await runExit(
      restartCommand("nonexistent"),
      layer({
        findRunByName: () => Effect.succeed(null),
      })
    )
    expect(exit._tag).toBe("Failure")
  })

  test("tmux pane exists — kills and sends keys", async () => {
    const row = makeRunRow({
      id: 1,
      pid: 9999,
      tmux_session_id: "$0",
      tmux_window_id: "@0",
      tmux_pane_id: "%1",
      project: "/tmp/proj",
    })
    let sentCmd = null as string | null

    const { stdout } = await captureOutput(
      restartCommand("bold"),
      layer(
        {
          findRunByName: () =>
            Effect.succeed({ row, name: "bold_badger" }),
        },
        {
          isAlive: () => Effect.succeed(true),
          kill: () => Effect.succeed(undefined as void),
          waitForDeath: () => Effect.succeed(true),
        },
        {
          paneExists: () => Effect.succeed(true),
          sendKeys: (_target: string, cmd: string) =>
            Effect.sync(() => {
              sentCmd = cmd
            }),
        }
      )
    )

    expect(sentCmd).toContain("--resume")
    expect(sentCmd).toContain("/tmp/proj")
    expect(stdout.some((l) => l.includes("Restarted bold_badger"))).toBe(true)
  })

  test("tmux pane gone fails with TmuxPaneGone", async () => {
    const row = makeRunRow({
      id: 1,
      pid: null,
      tmux_session_id: "$0",
      tmux_window_id: "@0",
      tmux_pane_id: "%1",
    })

    const exit = await runExit(
      restartCommand("bold"),
      layer(
        {
          findRunByName: () =>
            Effect.succeed({ row, name: "bold_badger" }),
        },
        {},
        { paneExists: () => Effect.succeed(false) }
      )
    )
    expect(exit._tag).toBe("Failure")
  })

  test("no tmux session prints manual command", async () => {
    const row = makeRunRow({
      id: 1,
      pid: null,
      tmux_pane_id: null,
      project: "/tmp/proj",
    })

    const { stdout } = await captureOutput(
      restartCommand("bold"),
      layer({
        findRunByName: () =>
          Effect.succeed({ row, name: "bold_badger" }),
      })
    )

    expect(stdout.some((l) => l.includes("Run manually"))).toBe(true)
  })
})
