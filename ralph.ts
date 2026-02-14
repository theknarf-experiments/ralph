#!/usr/bin/env bun
/**
 * Ralph Wiggum loop — autonomous Claude Code iteration runner
 *
 * Run from any project directory with a PROMPT.md describing the task.
 */

import { Database } from "bun:sqlite";
import { program } from "commander";
import { spawn } from "bun";
import { existsSync, mkdirSync, readFileSync } from "fs";

// --- CLI ---

program
  .name("ralph")
  .description("Autonomous Claude Code iteration runner")
  .version("0.1.0")
  .option("--hours <n>", "max runtime in hours", parseFloat, 8)
  .option("--prompt <file>", "prompt file", "PROMPT.md")
  .option("--check <script>", "acceptance script — exits 0 = Ralph stops")
  .option("--resume", "resume last session for first iteration, then fresh")
  .parse();

const opts = program.opts<{
  hours: number;
  prompt: string;
  check?: string;
  resume?: boolean;
}>();

const LOG_DIR = ".ralph-logs";
const DB_PATH = `${LOG_DIR}/ralph.db`;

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
  console.error(`Edit the '# Task' section in ${opts.prompt} before running.`);
  process.exit(1);
}

if (opts.check && !existsSync(opts.check)) {
  console.error(`Error: Check script '${opts.check}' not found`);
  process.exit(1);
}

// --- Database ---

mkdirSync(LOG_DIR, { recursive: true });

const db = new Database(DB_PATH);
db.run("PRAGMA journal_mode = WAL");
db.run("PRAGMA synchronous = NORMAL");

db.run(`
  CREATE TABLE IF NOT EXISTS runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    started_at TEXT NOT NULL DEFAULT (datetime('now')),
    ended_at TEXT,
    prompt_file TEXT NOT NULL,
    hours REAL NOT NULL,
    session_id TEXT,
    iterations INTEGER DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'running'
  )
`);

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
`);

db.run(`
  CREATE INDEX IF NOT EXISTS idx_events_run ON events(run_id)
`);
db.run(`
  CREATE INDEX IF NOT EXISTS idx_events_type ON events(type)
`);

const insertRun = db.prepare(
  "INSERT INTO runs (prompt_file, hours) VALUES (?, ?)"
);
const updateRun = db.prepare(
  "UPDATE runs SET ended_at = datetime('now'), iterations = ?, status = ?, session_id = ? WHERE id = ?"
);
const insertEvent = db.prepare(
  "INSERT INTO events (run_id, iteration, type, detail, raw_json) VALUES (?, ?, ?, ?, ?)"
);
const getLastSessionId = db.prepare(
  "SELECT session_id FROM runs WHERE session_id IS NOT NULL ORDER BY id DESC LIMIT 1"
);

const runId = Number(
  insertRun.run(opts.prompt, opts.hours).lastInsertRowid
);

let currentIteration = 0;

function logEvent(type: string, detail?: string, rawJson?: string) {
  insertEvent.run(runId, currentIteration, type, detail ?? null, rawJson ?? null);
}

// --- Colors ---

const c = {
  dim: (s: string) => `\x1b[2m${s}\x1b[0m`,
  cyan: (s: string) => `\x1b[36m${s}\x1b[0m`,
  green: (s: string) => `\x1b[32m${s}\x1b[0m`,
  yellow: (s: string) => `\x1b[33m${s}\x1b[0m`,
  red: (s: string) => `\x1b[31m${s}\x1b[0m`,
  magenta: (s: string) => `\x1b[35m${s}\x1b[0m`,
  bold: (s: string) => `\x1b[1m${s}\x1b[0m`,
  boldCyan: (s: string) => `\x1b[1;36m${s}\x1b[0m`,
  boldGreen: (s: string) => `\x1b[1;32m${s}\x1b[0m`,
  boldRed: (s: string) => `\x1b[1;31m${s}\x1b[0m`,
};

// --- Console output ---

function ts(): string {
  return new Date().toLocaleTimeString("en-GB", { hour12: false });
}

function log(msg: string, coloredMsg?: string) {
  console.log(`${c.dim(`[${ts()}]`)} ${coloredMsg ?? msg}`);
}

// --- Stream-JSON filter ---

function shortenPath(path: string): string {
  const prefixes = [process.cwd() + "/", "./"];
  for (const p of prefixes) {
    if (path.startsWith(p)) return path.slice(p.length);
  }
  return path;
}

function summarizeBash(cmd: string): string {
  cmd = cmd.trim();
  return cmd.length > 120 ? cmd.slice(0, 120) + "..." : cmd;
}

function extractTestSummary(text: string): string | null {
  let m = text.match(/test result: ok\. (\d+) passed/);
  if (m) return `${m[1]} passed`;
  m = text.match(/test result: FAILED\. (\d+) passed.*?(\d+) failed/);
  if (m) return `${m[1]} passed, ${m[2]} failed`;
  m = text.match(/(\d+) passed.*?(\d+) failed/);
  if (m) return `${m[1]} passed, ${m[2]} failed`;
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

let lastSessionId: string | null = null;

function processStreamLine(line: string) {
  let event: any;
  try {
    event = JSON.parse(line);
  } catch {
    return;
  }

  // Capture session ID
  if (event.session_id && event.session_id !== lastSessionId) {
    lastSessionId = event.session_id;
  }

  const type = event.type;

  if (type === "assistant") {
    const content = event.message?.content ?? [];
    for (const block of content) {
      if (block.type === "tool_use") {
        const name: string = block.name ?? "?";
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
        for (const l of text.split("\n")) {
          const trimmed = l.trim();
          if (trimmed) {
            const msg =
              trimmed.length > 150 ? trimmed.slice(0, 150) + "..." : trimmed;
            log(`  ... ${msg}`, c.dim(`  ... ${msg}`));
          }
        }
        if (text) logEvent("text", text);
      }
    }
  }

  if (type === "result") {
    const result = event.result ?? "";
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
): Promise<void> {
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

  const reader = proc.stdout.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";

    for (const line of lines) {
      if (line.trim()) processStreamLine(line.trim());
    }
  }

  if (buffer.trim()) processStreamLine(buffer.trim());

  await proc.exited;
  currentProcess = null;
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

  if (stdout.trim()) {
    for (const line of stdout.trim().split("\n")) {
      log(`  check: ${line}`);
    }
  }

  return code === 0;
}

// --- Signal handling ---

let currentProcess: ReturnType<typeof spawn> | null = null;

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

// --- Main loop ---

const startTime = Date.now();
const deadlineMs = startTime + opts.hours * 3600 * 1000;
const deadlineStr = new Date(deadlineMs).toLocaleTimeString("en-GB", {
  hour12: false,
});

let resumeId: string | undefined;
if (opts.resume) {
  const row = getLastSessionId.get() as { session_id: string } | null;
  if (row) resumeId = row.session_id;
}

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
  await runIteration(prompt, isResume ? resumeId : undefined);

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
log(`Time's up after ${currentIteration} iterations (${elapsedMin}m elapsed)`);
console.log("");
console.log("============================================");
console.log(
  `  Ralph ran ${currentIteration} iterations over ${elapsedMin}m`
);
console.log(`  DB: ${DB_PATH}`);
console.log("============================================");
shutdown("timeout", 0);
