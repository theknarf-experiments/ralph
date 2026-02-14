import type { Command } from "commander";
import { spawn } from "bun";
import { existsSync, readFileSync } from "fs";
import { z } from "zod";
import { openDb, getTmuxInfo, DB_PATH, SessionIdRow } from "./db";
import { c, log, shortenPath, summarizeBash } from "./log";

// --- Schemas ---

const CliOpts = z.object({
  hours: z.number(),
  prompt: z.string(),
  check: z.string().optional(),
  resume: z.boolean().optional(),
});

const ContentBlock = z.object({
  type: z.string(),
  name: z.string().optional(),
  input: z.record(z.string(), z.unknown()).optional(),
  text: z.string().optional(),
});

const BaseEvent = z.object({
  type: z.string(),
  session_id: z.string().optional(),
});

const AssistantEvent = z.object({
  type: z.literal("assistant"),
  session_id: z.string().optional(),
  message: z.object({
    content: z.array(ContentBlock).default([]),
  }),
});

const ResultEvent = z.object({
  type: z.literal("result"),
  session_id: z.string().optional(),
  result: z.string().default(""),
});

// --- Stream helpers ---

function extractTestSummary(text: string): string | null {
  const ok = text.match(/test result: ok\. (\d+) passed/);
  if (ok) return `${ok[1]} passed`;
  const fail = text.match(/test result: FAILED\. (\d+) passed.*?(\d+) failed/)
    ?? text.match(/(\d+) passed.*?(\d+) failed/);
  if (fail) return `${fail[1]} passed, ${fail[2]} failed`;
  return null;
}

function extractBuildResult(text: string): string | null {
  if (text.includes("Finished")) {
    const m = text.match(/Finished.*?in (.+)/);
    return m ? `ok (${m[1].trim()})` : "ok";
  }
  if (text.includes("error[E")) {
    const errors = text.match(/error\[E\d+\]/g);
    const n = errors?.length ?? 0;
    return `FAILED (${n} error${n !== 1 ? "s" : ""})`;
  }
  return null;
}

// --- Main loop ---

export async function runLoop(program: Command) {
  const opts = CliOpts.parse(program.opts());

  // --- Validate ---

  if (!existsSync(opts.prompt)) {
    console.error(`Error: ${opts.prompt} not found`);
    process.exit(1);
  }

  const promptContent = readFileSync(opts.prompt, "utf-8");
  if (promptContent.includes("TODO: Describe the task here")) {
    console.error(
      "Error: Prompt file still has the placeholder task description."
    );
    console.error(
      `Edit the '# Task' section in ${opts.prompt} before running.`
    );
    process.exit(1);
  }

  if (opts.check && !existsSync(opts.check)) {
    console.error(`Error: Check script '${opts.check}' not found`);
    process.exit(1);
  }

  // --- Database ---

  const db = openDb();
  const projectDir = process.cwd();
  const tmux = await getTmuxInfo();

  const insertRun = db.prepare(
    "INSERT INTO runs (prompt_file, hours, project, pid, tmux_session, tmux_window, tmux_pane) VALUES (?, ?, ?, ?, ?, ?, ?)"
  );
  const updateRun = db.prepare(
    "UPDATE runs SET ended_at = datetime('now'), iterations = ?, status = ?, session_id = ? WHERE id = ?"
  );
  const insertEvent = db.prepare(
    "INSERT INTO events (run_id, iteration, type, detail, raw_json) VALUES (?, ?, ?, ?, ?)"
  );
  const getLastSessionId = db.prepare(
    "SELECT session_id FROM runs WHERE session_id IS NOT NULL AND project = ? ORDER BY id DESC LIMIT 1"
  );

  const runId = Number(
    insertRun.run(
      opts.prompt,
      opts.hours,
      projectDir,
      process.pid,
      tmux?.session ?? null,
      tmux?.window ?? null,
      tmux?.pane ?? null
    ).lastInsertRowid
  );

  let currentIteration = 0;
  let lastSessionId: string | null = null;
  let currentProcess: ReturnType<typeof spawn> | null = null;

  function logEvent(type: string, detail?: string, rawJson?: string) {
    insertEvent.run(
      runId,
      currentIteration,
      type,
      detail ?? null,
      rawJson ?? null
    );
  }

  function processStreamLine(line: string) {
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch {
      return;
    }

    const base = BaseEvent.safeParse(raw);
    if (!base.success) return;

    // Capture session ID from any event type
    const { session_id } = base.data;
    if (session_id && session_id !== lastSessionId) {
      lastSessionId = session_id;
    }

    if (base.data.type === "assistant") {
      const parsed = AssistantEvent.safeParse(raw);
      if (!parsed.success) return;

      for (const block of parsed.data.message.content) {
        if (block.type === "tool_use") {
          const name = block.name ?? "?";
          const inp = block.input ?? {};

          switch (name) {
            case "Read": {
              const p = shortenPath(inp.file_path ?? "?");
              log(`READ  ${p}`, `${c.dim("READ")}  ${p}`);
              logEvent("read", p, line);
              break;
            }
            case "Edit": {
              const p = shortenPath(inp.file_path ?? "?");
              log(`EDIT  ${p}`, `${c.yellow("EDIT")}  ${p}`);
              logEvent("edit", p, line);
              break;
            }
            case "Write": {
              const p = shortenPath(inp.file_path ?? "?");
              log(`WRITE ${p}`, `${c.yellow("WRITE")} ${p}`);
              logEvent("write", p, line);
              break;
            }
            case "Glob": {
              const p = inp.pattern ?? "?";
              log(`GLOB  ${p}`, `${c.dim("GLOB")}  ${c.dim(p)}`);
              logEvent("glob", p);
              break;
            }
            case "Grep": {
              const p = inp.pattern ?? "?";
              log(`GREP  ${p}`, `${c.cyan("GREP")}  ${p}`);
              logEvent("grep", p);
              break;
            }
            case "Bash": {
              const cmd = summarizeBash(inp.command ?? "?");
              log(`BASH  ${cmd}`, `${c.magenta("BASH")}  ${cmd}`);
              logEvent("bash", cmd, line);
              break;
            }
            case "Task": {
              const d = inp.description ?? "?";
              log(`TASK  ${d}`, `${c.boldCyan("TASK")}  ${d}`);
              logEvent("task", d);
              break;
            }
            default:
              log(name.toUpperCase(), c.cyan(name.toUpperCase()));
              logEvent("tool", name);
          }
        } else if (block.type === "text") {
          const text = (block.text ?? "").trim();
          text.split("\n")
            .map((l) => l.trim())
            .filter(Boolean)
            .forEach((trimmed) => {
              const msg = trimmed.length > 150 ? trimmed.slice(0, 150) + "..." : trimmed;
              log(`  ... ${msg}`, c.dim(`  ... ${msg}`));
            });
          if (text) logEvent("text", text);
        }
      }
    }

    if (base.data.type === "result") {
      const parsed = ResultEvent.safeParse(raw);
      if (!parsed.success) return;

      const { result } = parsed.data;
      if (!result) return;

      const testSummary = extractTestSummary(result);
      if (testSummary) {
        const pass = !testSummary.includes("failed");
        const colored = pass
          ? c.boldGreen(`  => TEST ${testSummary}`)
          : c.boldRed(`  => TEST ${testSummary}`);
        log(`  => TEST ${testSummary}`, colored);
        logEvent(pass ? "test_pass" : "test_fail", testSummary);
        return;
      }

      const buildResult = extractBuildResult(result);
      if (buildResult) {
        const pass = buildResult.startsWith("ok");
        const colored = pass
          ? c.green(`  => BUILD ${buildResult}`)
          : c.boldRed(`  => BUILD ${buildResult}`);
        log(`  => BUILD ${buildResult}`, colored);
        logEvent(pass ? "build_ok" : "build_fail", buildResult);
        return;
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
    ];

    if (resumeSessionId) {
      cmd.push("--resume", resumeSessionId);
    }

    const proc = spawn({
      cmd,
      stdout: "pipe",
      stderr: "pipe",
    });

    currentProcess = proc;

    // Read stderr concurrently to avoid pipe buffer blocking
    const stderrPromise = new Response(proc.stderr).text();

    const reader = proc.stdout.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";

      lines.map((l) => l.trim()).filter(Boolean).forEach(processStreamLine);
    }

    if (buffer.trim()) processStreamLine(buffer.trim());

    const exitCode = await proc.exited;
    const stderr = await stderrPromise;
    currentProcess = null;

    return { exitCode, stderr };
  }

  // --- Check script ---

  async function runCheck(): Promise<boolean> {
    if (!opts.check) return false;

    log(`Running acceptance check: ${opts.check}`);
    const proc = spawn({
      cmd: [opts.check],
      stdout: "pipe",
      stderr: "pipe",
    });

    const stdout = await new Response(proc.stdout).text();
    const code = await proc.exited;

    stdout.trim().split("\n").filter(Boolean).forEach((line) => {
      log(`  check: ${line}`);
    });

    return code === 0;
  }

  // --- Signal handling ---

  function shutdown(status: string, code: number) {
    updateRun.run(currentIteration, status, lastSessionId, runId);
    db.close();
    process.exit(code);
  }

  process.on("SIGINT", () => {
    log("Interrupted");
    if (currentProcess) currentProcess.kill();
    shutdown("interrupted", 130);
  });

  process.on("SIGTERM", () => {
    log("Terminated");
    if (currentProcess) currentProcess.kill();
    shutdown("terminated", 143);
  });

  // --- Loop ---

  const startTime = Date.now();
  const deadlineMs = startTime + opts.hours * 3600 * 1000;
  const deadlineStr = new Date(deadlineMs).toLocaleTimeString("en-GB", {
    hour12: false,
  });

  const resumeId = opts.resume
    ? SessionIdRow.safeParse(getLastSessionId.get(projectDir)).data?.session_id
    : undefined;

  log("Ralph Wiggum loop starting");
  log(
    `Config: hours=${opts.hours} deadline=${deadlineStr} prompt=${opts.prompt}`
  );
  if (resumeId) log(`Resuming session: ${resumeId}`);
  if (opts.check) log(`Acceptance check: ${opts.check}`);
  log(`DB: ${DB_PATH}`);
  console.log("");

  logEvent("start", `hours=${opts.hours} prompt=${opts.prompt}`);

  while (Date.now() < deadlineMs) {
    currentIteration++;
    const remainingMin = Math.round((deadlineMs - Date.now()) / 60000);

    if (currentIteration === 1 && resumeId) {
      const msg = `=== Iteration ${currentIteration} RESUME (${remainingMin}m remaining) ===`;
      log(msg, c.boldCyan(msg));
    } else {
      const msg = `=== Iteration ${currentIteration} (${remainingMin}m remaining) ===`;
      log(msg, c.bold(msg));
    }

    logEvent("iteration_start", `iteration=${currentIteration}`);

    const isResume = currentIteration === 1 && resumeId !== undefined;
    const prompt = isResume ? "Continue." : readFileSync(opts.prompt, "utf-8");
    const { exitCode, stderr } = await runIteration(prompt, isResume ? resumeId : undefined);

    if (exitCode !== 0 && !lastSessionId) {
      const errMsg = stderr.trim() || `exit code ${exitCode}`;
      log(`Claude failed to start: ${errMsg}`, c.boldRed(`Claude failed to start: ${errMsg}`));
      logEvent("error", errMsg);
      shutdown("error", 1);
    }

    logEvent("iteration_end", `iteration=${currentIteration}`);

    console.log("");
    log(`Iteration ${currentIteration} complete`);

    if (opts.check) {
      const passed = await runCheck();
      if (passed) {
        log(`Acceptance check PASSED after iteration ${currentIteration}!`);
        logEvent("check_pass", `iteration=${currentIteration}`);
        console.log("");
        console.log("============================================");
        console.log(`  Ralph finished in ${currentIteration} iteration(s)`);
        console.log(`  DB: ${DB_PATH}`);
        console.log("============================================");
        shutdown("completed", 0);
      }
      log("Acceptance check not yet passing");
      logEvent("check_fail", `iteration=${currentIteration}`);
    }

    console.log("");
  }

  const elapsedMin = Math.round((Date.now() - startTime) / 60000);
  log(
    `Time's up after ${currentIteration} iterations (${elapsedMin}m elapsed)`
  );
  console.log("");
  console.log("============================================");
  console.log(
    `  Ralph ran ${currentIteration} iterations over ${elapsedMin}m`
  );
  console.log(`  DB: ${DB_PATH}`);
  console.log("============================================");
  shutdown("timeout", 0);
}
