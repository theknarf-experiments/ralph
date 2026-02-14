import { Effect, Layer, ServiceMap } from "effect"
import { Database } from "bun:sqlite"
import { mkdirSync } from "fs"
import { homedir } from "os"
import { z } from "zod"
import { generateName } from "../names"
import { AmbiguousName, RunNotFound } from "../errors"

// --- Path ---

const XDG_STATE_HOME =
  process.env.XDG_STATE_HOME || `${homedir()}/.local/state`
const DB_DIR = `${XDG_STATE_HOME}/ralph`
export const DB_PATH = `${DB_DIR}/ralph.db`

// --- Schemas ---

export const RunRow = z.object({
  id: z.number(),
  started_at: z.string(),
  ended_at: z.string().nullable(),
  prompt_file: z.string(),
  hours: z.number(),
  session_id: z.string().nullable(),
  iterations: z.number(),
  status: z.string(),
  project: z.string().nullable(),
  pid: z.number().nullable(),
  tmux_session_id: z.string().nullable(),
  tmux_window_id: z.string().nullable(),
  tmux_pane_id: z.string().nullable(),
})
export type RunRow = z.infer<typeof RunRow>

export const EventRow = z.object({
  id: z.number(),
  run_id: z.number(),
  iteration: z.number(),
  timestamp: z.string(),
  type: z.string(),
  detail: z.string().nullable(),
})
export type EventRow = z.infer<typeof EventRow>

const SessionIdRow = z.object({
  session_id: z.string(),
})

export const RunStatusCheck = z.object({
  status: z.string(),
})

// --- Service ---

export interface InsertRunOpts {
  promptFile: string
  hours: number
  project: string
  pid: number
  tmuxSessionId: string | null
  tmuxWindowId: string | null
  tmuxPaneId: string | null
}

export class Db extends ServiceMap.Service<
  Db,
  {
    // Runs
    readonly insertRun: (opts: InsertRunOpts) => Effect.Effect<number>
    readonly updateRun: (
      runId: number,
      iterations: number,
      status: string,
      sessionId: string | null
    ) => Effect.Effect<void>
    readonly findRunByName: (
      name?: string,
      statusFilter?: string
    ) => Effect.Effect<
      { row: RunRow; name: string } | null,
      AmbiguousName
    >
    readonly getRunningRuns: () => Effect.Effect<RunRow[]>
    readonly markCrashed: (id: number) => Effect.Effect<void>
    readonly getRunStatus: (runId: number) => Effect.Effect<string | null>
    // Events
    readonly insertEvent: (
      runId: number,
      iteration: number,
      type: string,
      detail?: string,
      rawJson?: string
    ) => Effect.Effect<void>
    readonly getEvents: (runId: number) => Effect.Effect<EventRow[]>
    readonly getEventsSince: (
      runId: number,
      afterId: number
    ) => Effect.Effect<EventRow[]>
    // Session
    readonly getLastSessionId: (
      project: string
    ) => Effect.Effect<string | undefined>
  }
>()("Db") {}

// --- Layer ---

function openDb(path?: string): Database {
  if (!path) mkdirSync(DB_DIR, { recursive: true })
  const db = new Database(path ?? DB_PATH)
  db.run("PRAGMA journal_mode = WAL")
  db.run("PRAGMA synchronous = NORMAL")

  db.run(`
    CREATE TABLE IF NOT EXISTS runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      started_at TEXT NOT NULL DEFAULT (datetime('now')),
      ended_at TEXT,
      prompt_file TEXT NOT NULL,
      hours REAL NOT NULL,
      session_id TEXT,
      iterations INTEGER DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'running',
      project TEXT,
      pid INTEGER,
      tmux_session_id TEXT,
      tmux_window_id TEXT,
      tmux_pane_id TEXT
    )
  `)

  // Migration: add columns for existing databases
  for (const col of [
    "project TEXT",
    "pid INTEGER",
    "tmux_session_id TEXT",
    "tmux_window_id TEXT",
    "tmux_pane_id TEXT",
  ]) {
    try {
      db.run(`ALTER TABLE runs ADD COLUMN ${col}`)
    } catch {}
  }

  db.run(`
    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id INTEGER NOT NULL REFERENCES runs(id),
      iteration INTEGER NOT NULL,
      timestamp TEXT NOT NULL DEFAULT (datetime('now')),
      type TEXT NOT NULL,
      detail TEXT,
      raw_json TEXT
    )
  `)

  db.run(`CREATE INDEX IF NOT EXISTS idx_events_run ON events(run_id)`)
  db.run(`CREATE INDEX IF NOT EXISTS idx_events_type ON events(type)`)

  return db
}

export function makeDbLayer(dbPath?: string) {
  return Layer.effect(Db)(
    Effect.gen(function* () {
      let db: Database

      yield* Effect.acquireRelease(
        Effect.sync(() => {
          db = openDb(dbPath)
          return db
        }),
      () => Effect.sync(() => db.close())
    )

    const stmtInsertRun = db!.prepare(
      "INSERT INTO runs (prompt_file, hours, project, pid, tmux_session_id, tmux_window_id, tmux_pane_id) VALUES (?, ?, ?, ?, ?, ?, ?)"
    )
    const stmtUpdateRun = db!.prepare(
      "UPDATE runs SET ended_at = datetime('now'), iterations = ?, status = ?, session_id = ? WHERE id = ?"
    )
    const stmtInsertEvent = db!.prepare(
      "INSERT INTO events (run_id, iteration, type, detail, raw_json) VALUES (?, ?, ?, ?, ?)"
    )
    const stmtGetLastSessionId = db!.prepare(
      "SELECT session_id FROM runs WHERE session_id IS NOT NULL AND project = ? ORDER BY id DESC LIMIT 1"
    )

    return Db.of({
        insertRun: (opts) =>
          Effect.sync(() =>
            Number(
              stmtInsertRun.run(
                opts.promptFile,
                opts.hours,
                opts.project,
                opts.pid,
                opts.tmuxSessionId,
                opts.tmuxWindowId,
                opts.tmuxPaneId
              ).lastInsertRowid
            )
          ),

        updateRun: (runId, iterations, status, sessionId) =>
          Effect.sync(() => {
            stmtUpdateRun.run(iterations, status, sessionId, runId)
          }),

        findRunByName: (name?, statusFilter?) =>
          Effect.gen(function* () {
            const query = statusFilter
              ? "SELECT * FROM runs WHERE status = ? ORDER BY id DESC"
              : "SELECT * FROM runs ORDER BY id DESC"
            const params = statusFilter ? [statusFilter] : []
            const rows = z
              .array(RunRow)
              .parse(db!.prepare(query).all(...params))

            if (!name) {
              const first = rows[0]
              if (!first) return null
              return { row: first, name: generateName(first.id) }
            }

            const named = rows.map((row) => ({
              row,
              name: generateName(row.id),
            }))

            const exact = named.find((m) => m.name === name)
            if (exact) return exact

            const matches = named.filter((m) => m.name.startsWith(name))
            if (matches.length === 1) return matches[0]!
            if (matches.length > 1) {
              return yield* Effect.fail(
                new AmbiguousName({
                  name,
                  matches: matches.map((m) => m.name),
                })
              )
            }

            return null
          }),

        getRunningRuns: () =>
          Effect.sync(() =>
            z
              .array(RunRow)
              .parse(
                db!
                  .prepare(
                    "SELECT * FROM runs WHERE status = 'running' ORDER BY id"
                  )
                  .all()
              )
          ),

        markCrashed: (id) =>
          Effect.sync(() => {
            db!.prepare(
              "UPDATE runs SET status = 'crashed', ended_at = datetime('now') WHERE id = ?"
            ).run(id)
          }),

        getRunStatus: (runId) =>
          Effect.sync(() => {
            const row = RunStatusCheck.nullable().safeParse(
              db!.prepare("SELECT status FROM runs WHERE id = ?").get(runId)
            )
            return row.success ? row.data?.status ?? null : null
          }),

        insertEvent: (runId, iteration, type, detail?, rawJson?) =>
          Effect.sync(() => {
            stmtInsertEvent.run(
              runId,
              iteration,
              type,
              detail ?? null,
              rawJson ?? null
            )
          }),

        getEvents: (runId) =>
          Effect.sync(() =>
            z
              .array(EventRow)
              .parse(
                db!
                  .prepare(
                    "SELECT id, run_id, iteration, timestamp, type, detail FROM events WHERE run_id = ? ORDER BY id"
                  )
                  .all(runId)
              )
          ),

        getEventsSince: (runId, afterId) =>
          Effect.sync(() =>
            z
              .array(EventRow)
              .parse(
                db!
                  .prepare(
                    "SELECT id, run_id, iteration, timestamp, type, detail FROM events WHERE run_id = ? AND id > ? ORDER BY id"
                  )
                  .all(runId, afterId)
              )
          ),

        getLastSessionId: (project) =>
          Effect.sync(() =>
            SessionIdRow.safeParse(stmtGetLastSessionId.get(project)).data
              ?.session_id
          ),
      })
    })
  )
}

export const DbLive = makeDbLayer()
