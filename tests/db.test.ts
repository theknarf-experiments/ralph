import { describe, test, expect, beforeEach, afterEach } from "bun:test"
import { Effect } from "effect"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { Db, makeDbLayer } from "../src/services/Db"

let tempDir: string
let layer: ReturnType<typeof makeDbLayer>

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "ralph-test-"))
  layer = makeDbLayer(join(tempDir, "test.db"))
})

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true })
})

function run<A>(effect: Effect.Effect<A, any, Db>) {
  return Effect.runPromise(effect.pipe(Effect.scoped, Effect.provide(layer)))
}

const testRun = {
  promptFile: "PROMPT.md",
  hours: 8,
  project: "/tmp/test",
  pid: 1234,
  tmuxSessionId: null,
  tmuxWindowId: null,
  tmuxPaneId: null,
}

describe("Db service", () => {
  describe("insertRun", () => {
    test("returns auto-incremented IDs", async () => {
      const ids = await run(
        Effect.gen(function* () {
          const db = yield* Effect.service(Db)
          const id1 = yield* db.insertRun(testRun)
          const id2 = yield* db.insertRun(testRun)
          const id3 = yield* db.insertRun(testRun)
          return [id1, id2, id3]
        })
      )
      expect(ids).toEqual([1, 2, 3])
    })
  })

  describe("updateRun + getRunStatus", () => {
    test("round-trips status correctly", async () => {
      const status = await run(
        Effect.gen(function* () {
          const db = yield* Effect.service(Db)
          const id = yield* db.insertRun(testRun)
          yield* db.updateRun(id, 5, "completed", "sess-123")
          return yield* db.getRunStatus(id)
        })
      )
      expect(status).toBe("completed")
    })
  })

  describe("getRunningRuns", () => {
    test("returns only running rows", async () => {
      const rows = await run(
        Effect.gen(function* () {
          const db = yield* Effect.service(Db)
          const id1 = yield* db.insertRun(testRun)
          yield* db.insertRun(testRun)
          yield* db.updateRun(id1, 0, "completed", null)
          return yield* db.getRunningRuns()
        })
      )
      expect(rows.length).toBe(1)
      expect(rows[0]!.id).toBe(2)
    })
  })

  describe("markCrashed", () => {
    test("sets status to crashed", async () => {
      const status = await run(
        Effect.gen(function* () {
          const db = yield* Effect.service(Db)
          const id = yield* db.insertRun(testRun)
          yield* db.markCrashed(id)
          return yield* db.getRunStatus(id)
        })
      )
      expect(status).toBe("crashed")
    })
  })

  describe("findRunByName", () => {
    test("no name returns most recent run", async () => {
      const result = await run(
        Effect.gen(function* () {
          const db = yield* Effect.service(Db)
          yield* db.insertRun(testRun)
          yield* db.insertRun(testRun)
          return yield* db.findRunByName()
        })
      )
      expect(result).not.toBeNull()
      expect(result!.row.id).toBe(2)
    })

    test("exact name match", async () => {
      const result = await run(
        Effect.gen(function* () {
          const db = yield* Effect.service(Db)
          yield* db.insertRun(testRun)
          // id=1 generates "bold_badger"
          return yield* db.findRunByName("bold_badger")
        })
      )
      expect(result).not.toBeNull()
      expect(result!.row.id).toBe(1)
    })

    test("prefix match with single result", async () => {
      const result = await run(
        Effect.gen(function* () {
          const db = yield* Effect.service(Db)
          yield* db.insertRun(testRun)
          return yield* db.findRunByName("bold_b")
        })
      )
      expect(result).not.toBeNull()
      expect(result!.name).toBe("bold_badger")
    })

    test("no match returns null", async () => {
      const result = await run(
        Effect.gen(function* () {
          const db = yield* Effect.service(Db)
          yield* db.insertRun(testRun)
          return yield* db.findRunByName("nonexistent")
        })
      )
      expect(result).toBeNull()
    })

    test("ambiguous prefix fails with AmbiguousName", async () => {
      // id=1 = "bold_badger", id=2 = "brave_badger" — both start with "b"
      const exit = await Effect.runPromiseExit(
        Effect.gen(function* () {
          const db = yield* Effect.service(Db)
          yield* db.insertRun(testRun)
          yield* db.insertRun(testRun)
          return yield* db.findRunByName("b")
        }).pipe(Effect.scoped, Effect.provide(layer))
      )
      // Should be a failure
      expect(exit._tag).toBe("Failure")
    })

    test("statusFilter limits results", async () => {
      const result = await run(
        Effect.gen(function* () {
          const db = yield* Effect.service(Db)
          const id = yield* db.insertRun(testRun)
          yield* db.updateRun(id, 0, "completed", null)
          return yield* db.findRunByName(undefined, "running")
        })
      )
      expect(result).toBeNull()
    })
  })

  describe("events", () => {
    test("insertEvent + getEvents round-trips", async () => {
      const events = await run(
        Effect.gen(function* () {
          const db = yield* Effect.service(Db)
          const id = yield* db.insertRun(testRun)
          yield* db.insertEvent(id, 1, "start", "hours=8")
          yield* db.insertEvent(id, 1, "bash", "git status")
          return yield* db.getEvents(id)
        })
      )
      expect(events.length).toBe(2)
      expect(events[0]!.type).toBe("start")
      expect(events[0]!.detail).toBe("hours=8")
      expect(events[1]!.type).toBe("bash")
    })

    test("getEventsSince returns only newer events", async () => {
      const events = await run(
        Effect.gen(function* () {
          const db = yield* Effect.service(Db)
          const id = yield* db.insertRun(testRun)
          yield* db.insertEvent(id, 1, "start")
          yield* db.insertEvent(id, 1, "bash", "cmd1")
          yield* db.insertEvent(id, 1, "edit", "file.ts")
          const all = yield* db.getEvents(id)
          const afterFirst = yield* db.getEventsSince(id, all[0]!.id)
          return afterFirst
        })
      )
      expect(events.length).toBe(2)
      expect(events[0]!.type).toBe("bash")
      expect(events[1]!.type).toBe("edit")
    })
  })

  describe("getLastSessionId", () => {
    test("returns most recent session for project", async () => {
      const sessionId = await run(
        Effect.gen(function* () {
          const db = yield* Effect.service(Db)
          const id1 = yield* db.insertRun(testRun)
          yield* db.updateRun(id1, 1, "completed", "sess-old")
          const id2 = yield* db.insertRun(testRun)
          yield* db.updateRun(id2, 1, "completed", "sess-new")
          return yield* db.getLastSessionId("/tmp/test")
        })
      )
      expect(sessionId).toBe("sess-new")
    })

    test("returns undefined when no sessions exist", async () => {
      const sessionId = await run(
        Effect.gen(function* () {
          const db = yield* Effect.service(Db)
          return yield* db.getLastSessionId("/tmp/no-such")
        })
      )
      expect(sessionId).toBeUndefined()
    })
  })
})
