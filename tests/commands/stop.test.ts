import { describe, test, expect } from "bun:test"
import { Effect, Layer } from "effect"
import { stopCommand } from "../../src/commands/stop"
import { mockDb, mockPm, captureOutput, runExit, makeRunRow } from "../helpers"

function layer(
  dbOverrides: Record<string, unknown> = {},
  pmOverrides: Record<string, unknown> = {}
) {
  return Layer.mergeAll(mockDb(dbOverrides), mockPm(pmOverrides))
}

describe("stopCommand", () => {
  test("run not found fails with RunNotFound", async () => {
    const exit = await runExit(
      stopCommand("nonexistent"),
      layer({ findRunByName: () => Effect.succeed(null) })
    )
    expect(exit._tag).toBe("Failure")
  })

  test("no PID fails with ProcessNotRecorded", async () => {
    const row = makeRunRow({ pid: null })
    const exit = await runExit(
      stopCommand("bold"),
      layer({
        findRunByName: () =>
          Effect.succeed({ row, name: "bold_badger" }),
      })
    )
    expect(exit._tag).toBe("Failure")
  })

  test("already dead process marks crashed", async () => {
    const row = makeRunRow({ id: 1, pid: 9999 })
    let crashedId = null as number | null

    await captureOutput(
      stopCommand("bold"),
      layer(
        {
          findRunByName: () =>
            Effect.succeed({ row, name: "bold_badger" }),
          markCrashed: (id: number) =>
            Effect.sync(() => {
              crashedId = id
            }),
        },
        { isAlive: () => Effect.succeed(false) }
      )
    )
    expect(crashedId).toBe(1)
  })

  test("alive process sends SIGTERM and waits", async () => {
    const row = makeRunRow({ id: 1, pid: 9999 })
    const signals: (string | number | undefined)[] = []

    const { stdout } = await captureOutput(
      stopCommand("bold"),
      layer(
        {
          findRunByName: () =>
            Effect.succeed({ row, name: "bold_badger" }),
        },
        {
          isAlive: () => Effect.succeed(true),
          kill: (_pid: number, signal?: string | number) =>
            Effect.sync(() => {
              signals.push(signal)
            }),
          waitForDeath: () => Effect.succeed(true),
        }
      )
    )

    expect(signals).toEqual(["SIGTERM"])
    expect(stdout.some((l) => l.includes("Stopped bold_badger"))).toBe(true)
  })

  test("process that won't die gets SIGKILL", async () => {
    const row = makeRunRow({ id: 1, pid: 9999 })
    const signals: (string | number | undefined)[] = []

    await captureOutput(
      stopCommand("bold"),
      layer(
        {
          findRunByName: () =>
            Effect.succeed({ row, name: "bold_badger" }),
        },
        {
          isAlive: () => Effect.succeed(true),
          kill: (_pid: number, signal?: string | number) =>
            Effect.sync(() => {
              signals.push(signal)
            }),
          waitForDeath: () => Effect.succeed(false),
        }
      )
    )

    expect(signals).toEqual(["SIGTERM", 9])
  })
})
