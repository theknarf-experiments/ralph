import { Effect, Scope } from "effect"
import { spawn } from "bun"
import { existsSync, readFileSync } from "fs"
import { z } from "zod"
import { Db, DB_PATH } from "../services/Db"
import { Tmux } from "../services/Tmux"
import { InvalidPrompt } from "../errors"
import { Console } from "../services/Console"
import { c, shortenPath, summarizeBash } from "../log"

// --- Schemas ---

const CliOpts = z.object({
  hours: z.number(),
  prompt: z.string(),
  check: z.string().optional(),
  resume: z.boolean().optional(),
})
export type CliOpts = z.infer<typeof CliOpts>

const ContentBlock = z.object({
  type: z.string(),
  name: z.string().optional(),
  input: z.record(z.string(), z.unknown()).optional(),
  text: z.string().optional(),
})

const BaseEvent = z.object({
  type: z.string(),
  session_id: z.string().optional(),
})

const AssistantEvent = z.object({
  type: z.literal("assistant"),
  session_id: z.string().optional(),
  message: z.object({
    content: z.array(ContentBlock).default([]),
  }),
})

const ResultEvent = z.object({
  type: z.literal("result"),
  session_id: z.string().optional(),
  result: z.string().default(""),
})

// --- Stream helpers ---

export function extractTestSummary(text: string): string | null {
  const ok = text.match(/test result: ok\. (\d+) passed/)
  if (ok?.[1]) return `${ok[1]} passed`
  const fail =
    text.match(/test result: FAILED\. (\d+) passed.*?(\d+) failed/) ??
    text.match(/(\d+) passed.*?(\d+) failed/)
  if (fail?.[1] && fail[2]) return `${fail[1]} passed, ${fail[2]} failed`
  return null
}

export function extractBuildResult(text: string): string | null {
  if (text.includes("Finished")) {
    const m = text.match(/Finished.*?in (.+)/)
    return m?.[1] ? `ok (${m[1].trim()})` : "ok"
  }
  if (text.includes("error[E")) {
    const errors = text.match(/error\[E\d+\]/g)
    const n = errors?.length ?? 0
    return `FAILED (${n} error${n !== 1 ? "s" : ""})`
  }
  return null
}

// --- Main loop ---

export const runCommand = (
  rawOpts: Record<string, unknown>
): Effect.Effect<void, InvalidPrompt, Db | Tmux | Console | Scope.Scope> =>
  Effect.gen(function* () {
    const opts = CliOpts.parse(rawOpts)

    // --- Validate ---

    if (!existsSync(opts.prompt)) {
      return yield* Effect.fail(
        new InvalidPrompt({ reason: `${opts.prompt} not found` })
      )
    }

    const promptContent = readFileSync(opts.prompt, "utf-8")
    if (promptContent.includes("TODO: Describe the task here")) {
      return yield* Effect.fail(
        new InvalidPrompt({
          reason: `Prompt file still has the placeholder task description.\nEdit the '# Task' section in ${opts.prompt} before running.`,
        })
      )
    }

    if (opts.check && !existsSync(opts.check)) {
      return yield* Effect.fail(
        new InvalidPrompt({
          reason: `Check script '${opts.check}' not found`,
        })
      )
    }

    // --- Database + Tmux ---

    const db = yield* Effect.service(Db)
    const tmuxSvc = yield* Effect.service(Tmux)
    const con = yield* Effect.service(Console)
    const projectDir = process.cwd()
    const tmux = yield* tmuxSvc.getInfo()

    const runId = yield* db.insertRun({
      promptFile: opts.prompt,
      hours: opts.hours,
      project: projectDir,
      pid: process.pid,
      tmuxSession: tmux?.session ?? null,
      tmuxWindow: tmux?.window ?? null,
      tmuxPane: tmux?.pane ?? null,
    })

    let currentIteration = 0
    let lastSessionId: string | null = null
    let currentProcess: ReturnType<typeof spawn> | null = null

    // --- Finalizer: update run on interrupt/completion ---

    let finalStatus = "timeout"
    yield* Effect.addFinalizer(() =>
      db.updateRun(runId, currentIteration, finalStatus, lastSessionId)
    )

    function logEvent(type: string, detail?: string, rawJson?: string) {
      Effect.runSync(
        db.insertEvent(runId, currentIteration, type, detail, rawJson)
      )
    }

    function processStreamLine(line: string) {
      let raw: unknown
      try {
        raw = JSON.parse(line)
      } catch {
        return
      }

      const base = BaseEvent.safeParse(raw)
      if (!base.success) return

      const { session_id } = base.data
      if (session_id && session_id !== lastSessionId) {
        lastSessionId = session_id
      }

      if (base.data.type === "assistant") {
        const parsed = AssistantEvent.safeParse(raw)
        if (!parsed.success) return

        for (const block of parsed.data.message.content) {
          if (block.type === "tool_use") {
            const name = block.name ?? "?"
            const inp = block.input ?? {}

            switch (name) {
              case "Read": {
                const p = shortenPath(String(inp.file_path ?? "?"))
                con.log(`READ  ${p}`, `${c.dim("READ")}  ${p}`)
                logEvent("read", p, line)
                break
              }
              case "Edit": {
                const p = shortenPath(String(inp.file_path ?? "?"))
                con.log(`EDIT  ${p}`, `${c.yellow("EDIT")}  ${p}`)
                logEvent("edit", p, line)
                break
              }
              case "Write": {
                const p = shortenPath(String(inp.file_path ?? "?"))
                con.log(`WRITE ${p}`, `${c.yellow("WRITE")} ${p}`)
                logEvent("write", p, line)
                break
              }
              case "Glob": {
                const p = String(inp.pattern ?? "?")
                con.log(`GLOB  ${p}`, `${c.dim("GLOB")}  ${c.dim(p)}`)
                logEvent("glob", p)
                break
              }
              case "Grep": {
                const p = String(inp.pattern ?? "?")
                con.log(`GREP  ${p}`, `${c.cyan("GREP")}  ${p}`)
                logEvent("grep", p)
                break
              }
              case "Bash": {
                const cmd = summarizeBash(String(inp.command ?? "?"))
                con.log(`BASH  ${cmd}`, `${c.magenta("BASH")}  ${cmd}`)
                logEvent("bash", cmd, line)
                break
              }
              case "Task": {
                const d = String(inp.description ?? "?")
                con.log(`TASK  ${d}`, `${c.boldCyan("TASK")}  ${d}`)
                logEvent("task", d)
                break
              }
              default:
                con.log(name.toUpperCase(), c.cyan(name.toUpperCase()))
                logEvent("tool", name)
            }
          } else if (block.type === "text") {
            const text = (block.text ?? "").trim()
            text
              .split("\n")
              .map((l) => l.trim())
              .filter(Boolean)
              .forEach((trimmed) => {
                const msg =
                  trimmed.length > 150
                    ? trimmed.slice(0, 150) + "..."
                    : trimmed
                con.log(`  ... ${msg}`, c.dim(`  ... ${msg}`))
              })
            if (text) logEvent("text", text)
          }
        }
      }

      if (base.data.type === "result") {
        const parsed = ResultEvent.safeParse(raw)
        if (!parsed.success) return

        const { result } = parsed.data
        if (!result) return

        const testSummary = extractTestSummary(result)
        if (testSummary) {
          const pass = !testSummary.includes("failed")
          const colored = pass
            ? c.boldGreen(`  => TEST ${testSummary}`)
            : c.boldRed(`  => TEST ${testSummary}`)
          con.log(`  => TEST ${testSummary}`, colored)
          logEvent(pass ? "test_pass" : "test_fail", testSummary)
          return
        }

        const buildResult = extractBuildResult(result)
        if (buildResult) {
          const pass = buildResult.startsWith("ok")
          const colored = pass
            ? c.green(`  => BUILD ${buildResult}`)
            : c.boldRed(`  => BUILD ${buildResult}`)
          con.log(`  => BUILD ${buildResult}`, colored)
          logEvent(pass ? "build_ok" : "build_fail", buildResult)
          return
        }
      }
    }

    // --- Run claude -p and stream output ---

    async function runIteration(
      prompt: string,
      resumeSessionId?: string
    ): Promise<{ exitCode: number; stderr: string }> {
      const cmd = [
        "claude",
        "-p",
        prompt,
        "--dangerously-skip-permissions",
        "--output-format",
        "stream-json",
        "--verbose",
      ]

      if (resumeSessionId) {
        cmd.push("--resume", resumeSessionId)
      }

      const proc = spawn({
        cmd,
        stdout: "pipe",
        stderr: "pipe",
      })

      currentProcess = proc

      const stderrPromise = new Response(proc.stderr).text()

      const reader = proc.stdout.getReader()
      const decoder = new TextDecoder()
      let buffer = ""

      while (true) {
        const { done, value } = await reader.read()
        if (done) break

        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split("\n")
        buffer = lines.pop() ?? ""

        lines
          .map((l) => l.trim())
          .filter(Boolean)
          .forEach(processStreamLine)
      }

      if (buffer.trim()) processStreamLine(buffer.trim())

      const exitCode = await proc.exited
      const stderr = await stderrPromise
      currentProcess = null

      return { exitCode, stderr }
    }

    // --- Check script ---

    async function runCheck(): Promise<boolean> {
      if (!opts.check) return false

      con.log(`Running acceptance check: ${opts.check}`)
      const proc = spawn({
        cmd: [opts.check],
        stdout: "pipe",
        stderr: "pipe",
      })

      const stdout = await new Response(proc.stdout).text()
      const code = await proc.exited

      stdout
        .trim()
        .split("\n")
        .filter(Boolean)
        .forEach((line) => {
          con.log(`  check: ${line}`)
        })

      return code === 0
    }

    // --- Signal handling ---

    function onSignal(signal: string) {
      con.log(signal === "SIGINT" ? "Interrupted" : "Terminated")
      if (currentProcess) currentProcess.kill()
      finalStatus = signal === "SIGINT" ? "interrupted" : "terminated"
    }

    process.on("SIGINT", () => onSignal("SIGINT"))
    process.on("SIGTERM", () => onSignal("SIGTERM"))

    // --- Loop ---

    const startTime = Date.now()
    const deadlineMs = startTime + opts.hours * 3600 * 1000
    const deadlineStr = new Date(deadlineMs).toLocaleTimeString("en-GB", {
      hour12: false,
    })

    const resumeId = opts.resume
      ? yield* db.getLastSessionId(projectDir)
      : undefined

    con.log("Ralph Wiggum loop starting")
    con.log(
      `Config: hours=${opts.hours} deadline=${deadlineStr} prompt=${opts.prompt}`
    )
    if (resumeId) con.log(`Resuming session: ${resumeId}`)
    if (opts.check) con.log(`Acceptance check: ${opts.check}`)
    con.log(`DB: ${DB_PATH}`)
    con.print("")

    logEvent("start", `hours=${opts.hours} prompt=${opts.prompt}`)

    while (Date.now() < deadlineMs) {
      currentIteration++
      const remainingMin = Math.round((deadlineMs - Date.now()) / 60000)

      if (currentIteration === 1 && resumeId) {
        const msg = `=== Iteration ${currentIteration} RESUME (${remainingMin}m remaining) ===`
        con.log(msg, c.boldCyan(msg))
      } else {
        const msg = `=== Iteration ${currentIteration} (${remainingMin}m remaining) ===`
        con.log(msg, c.bold(msg))
      }

      logEvent("iteration_start", `iteration=${currentIteration}`)

      const isResume = currentIteration === 1 && resumeId !== undefined
      const prompt = isResume
        ? "Continue."
        : readFileSync(opts.prompt, "utf-8")
      const { exitCode, stderr } = yield* Effect.promise(() =>
        runIteration(prompt, isResume ? resumeId : undefined)
      )

      if (exitCode !== 0 && !lastSessionId) {
        const errMsg = stderr.trim() || `exit code ${exitCode}`
        con.log(
          `Claude failed to start: ${errMsg}`,
          c.boldRed(`Claude failed to start: ${errMsg}`)
        )
        logEvent("error", errMsg)
        finalStatus = "error"
        process.exitCode = 1
        return
      }

      logEvent("iteration_end", `iteration=${currentIteration}`)

      con.print("")
      con.log(`Iteration ${currentIteration} complete`)

      if (opts.check) {
        const passed = yield* Effect.promise(() => runCheck())
        if (passed) {
          con.log(
            `Acceptance check PASSED after iteration ${currentIteration}!`
          )
          logEvent("check_pass", `iteration=${currentIteration}`)
          con.print("")
          con.print("============================================")
          con.print(
            `  Ralph finished in ${currentIteration} iteration(s)`
          )
          con.print(`  DB: ${DB_PATH}`)
          con.print("============================================")
          finalStatus = "completed"
          return
        }
        con.log("Acceptance check not yet passing")
        logEvent("check_fail", `iteration=${currentIteration}`)
      }

      con.print("")
    }

    const elapsedMin = Math.round((Date.now() - startTime) / 60000)
    con.log(
      `Time's up after ${currentIteration} iterations (${elapsedMin}m elapsed)`
    )
    con.print("")
    con.print("============================================")
    con.print(
      `  Ralph ran ${currentIteration} iterations over ${elapsedMin}m`
    )
    con.print(`  DB: ${DB_PATH}`)
    con.print("============================================")
    finalStatus = "timeout"
  })
