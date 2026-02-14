import { Effect, Layer } from "effect"
import { Db, type RunRow, type EventRow } from "../src/services/Db"
import { ProcessManager } from "../src/services/ProcessManager"
import { Tmux } from "../src/services/Tmux"
import { Console } from "../src/services/Console"

// --- No-op defaults ---

const noopDb = {
  insertRun: () => Effect.succeed(1),
  updateRun: () => Effect.succeed(undefined as void),
  findRunByName: () => Effect.succeed(null),
  getRunningRuns: () => Effect.succeed([] as RunRow[]),
  markCrashed: () => Effect.succeed(undefined as void),
  getRunStatus: () => Effect.succeed(null as string | null),
  insertEvent: () => Effect.succeed(undefined as void),
  getEvents: () => Effect.succeed([] as EventRow[]),
  getEventsSince: () => Effect.succeed([] as EventRow[]),
  getLastSessionId: () => Effect.succeed(undefined as string | undefined),
} as const

const noopPm = {
  isAlive: () => Effect.succeed(false),
  kill: () => Effect.succeed(undefined as void),
  waitForDeath: () => Effect.succeed(true),
  getTree: () => Effect.succeed(null),
} as const

const noopTmux = {
  getInfo: () => Effect.succeed(null),
  sendKeys: () => Effect.succeed(undefined as void),
  paneExists: () => Effect.succeed(false),
} as const

// --- Mock layer factories ---

export function mockDb(overrides: Record<string, unknown> = {}) {
  return Layer.succeed(Db)({ ...noopDb, ...overrides } as any)
}

export function mockPm(overrides: Record<string, unknown> = {}) {
  return Layer.succeed(ProcessManager)({ ...noopPm, ...overrides } as any)
}

export function mockTmux(overrides: Record<string, unknown> = {}) {
  return Layer.succeed(Tmux)({ ...noopTmux, ...overrides } as any)
}

// --- Console mock ---

export function mockConsole() {
  const stdout: string[] = []
  const stderr: string[] = []
  const layer = Layer.succeed(Console)({
    log: (msg: string) => stdout.push(msg),
    print: (...args: string[]) => stdout.push(args.join(" ")),
    error: (...args: string[]) => stderr.push(args.join(" ")),
  } as any)
  return { stdout, stderr, layer }
}

const noopConsoleLyr = Layer.succeed(Console)({
  log: () => {},
  print: () => {},
  error: () => {},
} as any)

// --- Output capture ---

export async function captureOutput<E>(
  effect: Effect.Effect<void, E, any>,
  layer: Layer.Layer<any>
): Promise<{ stdout: string[]; stderr: string[] }> {
  const mock = mockConsole()
  const fullLayer = Layer.mergeAll(layer, mock.layer)
  await Effect.runPromise(
    effect.pipe(Effect.scoped, Effect.provide(fullLayer))
  )
  return { stdout: mock.stdout, stderr: mock.stderr }
}

// --- Run effect with exit ---

export async function runExit<A, E>(
  effect: Effect.Effect<A, E, any>,
  layer: Layer.Layer<any>
) {
  const fullLayer = Layer.mergeAll(layer, noopConsoleLyr)
  return Effect.runPromiseExit(
    effect.pipe(Effect.scoped, Effect.provide(fullLayer))
  )
}

// --- Test data factories ---

export function makeRunRow(overrides: Partial<RunRow> = {}): RunRow {
  return {
    id: 1,
    started_at: "2026-01-01 00:00:00",
    ended_at: null,
    prompt_file: "PROMPT.md",
    hours: 8,
    session_id: null,
    iterations: 0,
    status: "running",
    project: "/tmp/test-project",
    pid: 12345,
    tmux_session_id: null,
    tmux_window_id: null,
    tmux_pane_id: null,
    ...overrides,
  }
}

export function makeEventRow(overrides: Partial<EventRow> = {}): EventRow {
  return {
    id: 1,
    run_id: 1,
    iteration: 1,
    timestamp: "2026-01-01 00:00:00",
    type: "start",
    detail: null,
    ...overrides,
  }
}
