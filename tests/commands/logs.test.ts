import { describe, test, expect } from "bun:test"
import { Effect, Layer } from "effect"
import { logsCommand } from "../../src/commands/logs"
import { mockDb, captureOutput, runExit, makeRunRow, makeEventRow } from "../helpers"

describe("logsCommand", () => {
  test("run not found fails with RunNotFound", async () => {
    const exit = await runExit(
      logsCommand("nonexistent", false),
      mockDb({ findRunByName: () => Effect.succeed(null) })
    )
    expect(exit._tag).toBe("Failure")
  })

  test("no name, no runs fails with RunNotFound", async () => {
    const exit = await runExit(
      logsCommand(undefined, false),
      mockDb({ findRunByName: () => Effect.succeed(null) })
    )
    expect(exit._tag).toBe("Failure")
  })

  test("displays header with run name and status", async () => {
    const row = makeRunRow({ id: 1, status: "completed", iterations: 5 })

    const { stdout } = await captureOutput(
      logsCommand("bold", false),
      mockDb({
        findRunByName: () =>
          Effect.succeed({ row, name: "bold_badger" }),
        getEvents: () => Effect.succeed([]),
      })
    )

    const output = stdout.join("\n")
    expect(output).toContain("bold_badger")
    expect(output).toContain("run #1")
    expect(output).toContain("completed")
  })

  test("events printed in order", async () => {
    const row = makeRunRow({ id: 1 })
    const events = [
      makeEventRow({ id: 1, type: "start", detail: "hours=8", timestamp: "2026-01-01 10:00:00" }),
      makeEventRow({ id: 2, type: "bash", detail: "git status", timestamp: "2026-01-01 10:00:05" }),
      makeEventRow({ id: 3, type: "edit", detail: "file.ts", timestamp: "2026-01-01 10:00:10" }),
    ]

    const { stdout } = await captureOutput(
      logsCommand("bold", false),
      mockDb({
        findRunByName: () =>
          Effect.succeed({ row, name: "bold_badger" }),
        getEvents: () => Effect.succeed(events),
      })
    )

    const output = stdout.join("\n")
    expect(output).toContain("start")
    expect(output).toContain("bash")
    expect(output).toContain("edit")
    // Verify order: start before bash before edit
    const startIdx = output.indexOf("start")
    const bashIdx = output.indexOf("git status")
    const editIdx = output.indexOf("file.ts")
    expect(startIdx).toBeLessThan(bashIdx)
    expect(bashIdx).toBeLessThan(editIdx)
  })
})
