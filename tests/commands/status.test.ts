import { describe, test, expect } from "bun:test"
import { Effect, Layer } from "effect"
import { statusCommand } from "../../src/commands/status"
import { mockDb, mockPm, captureOutput, makeRunRow } from "../helpers"

function layer(
  dbOverrides: Record<string, unknown> = {},
  pmOverrides: Record<string, unknown> = {}
) {
  return Layer.mergeAll(mockDb(dbOverrides), mockPm(pmOverrides))
}

describe("statusCommand", () => {
  test("no running runs prints message", async () => {
    const { stdout } = await captureOutput(statusCommand, layer())
    expect(stdout.some((l) => l.includes("No running Ralph processes"))).toBe(
      true
    )
  })

  test("one alive run prints table", async () => {
    const row = makeRunRow({ id: 1, pid: 9999, project: "/tmp/p" })
    const { stdout } = await captureOutput(
      statusCommand,
      layer(
        { getRunningRuns: () => Effect.succeed([row]) },
        { isAlive: () => Effect.succeed(true) }
      )
    )
    // Should contain the name and PID
    const output = stdout.join("\n")
    expect(output).toContain("bold_badger")
    expect(output).toContain("9999")
  })

  test("dead process is marked crashed and excluded", async () => {
    const row = makeRunRow({ id: 1, pid: 9999 })
    let crashedId = null as number | null

    const { stdout } = await captureOutput(
      statusCommand,
      layer(
        {
          getRunningRuns: () => Effect.succeed([row]),
          markCrashed: (id: number) =>
            Effect.sync(() => {
              crashedId = id
            }),
        },
        { isAlive: () => Effect.succeed(false) }
      )
    )

    expect(crashedId).toBe(1)
    expect(stdout.some((l) => l.includes("No running Ralph processes"))).toBe(
      true
    )
  })
})
