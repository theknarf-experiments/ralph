import { Database } from "bun:sqlite";
import { mkdirSync } from "fs";
import { homedir } from "os";
import { spawn } from "bun";
import { z } from "zod";
import { generateName } from "./names";

// --- Database ---

const XDG_STATE_HOME =
  process.env.XDG_STATE_HOME || `${homedir()}/.local/state`;
const DB_DIR = `${XDG_STATE_HOME}/ralph`;
export const DB_PATH = `${DB_DIR}/ralph.db`;

export function openDb(): Database {
  mkdirSync(DB_DIR, { recursive: true });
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
      status TEXT NOT NULL DEFAULT 'running',
      project TEXT,
      pid INTEGER,
      tmux_session TEXT,
      tmux_window TEXT,
      tmux_pane TEXT
    )
  `);

  // Migration: add columns for existing databases
  for (const col of [
    "project TEXT",
    "pid INTEGER",
    "tmux_session TEXT",
    "tmux_window TEXT",
    "tmux_pane TEXT",
  ]) {
    try {
      db.run(`ALTER TABLE runs ADD COLUMN ${col}`);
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
  `);

  db.run(`CREATE INDEX IF NOT EXISTS idx_events_run ON events(run_id)`);
  db.run(`CREATE INDEX IF NOT EXISTS idx_events_type ON events(type)`);

  return db;
}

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
  tmux_session: z.string().nullable(),
  tmux_window: z.string().nullable(),
  tmux_pane: z.string().nullable(),
});
export type RunRow = z.infer<typeof RunRow>;

export const EventRow = z.object({
  id: z.number(),
  run_id: z.number(),
  iteration: z.number(),
  timestamp: z.string(),
  type: z.string(),
  detail: z.string().nullable(),
});
export type EventRow = z.infer<typeof EventRow>;

export const SessionIdRow = z.object({
  session_id: z.string(),
});

export const RunStatusCheck = z.object({
  status: z.string(),
});

// --- Run lookup ---

export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function findRunByName(
  db: Database,
  name?: string,
  statusFilter?: string
): { row: RunRow; name: string } | null {
  let query = "SELECT * FROM runs";
  const params: unknown[] = [];
  if (statusFilter) {
    query += " WHERE status = ?";
    params.push(statusFilter);
  }
  query += " ORDER BY id DESC";

  const rows = z.array(RunRow).parse(db.prepare(query).all(...params));

  if (!name) {
    if (rows.length === 0) return null;
    return { row: rows[0], name: generateName(rows[0].id) };
  }

  // Exact match
  for (const row of rows) {
    const n = generateName(row.id);
    if (n === name) return { row, name: n };
  }

  // Prefix match
  const matches: Array<{ row: RunRow; name: string }> = [];
  for (const row of rows) {
    const n = generateName(row.id);
    if (n.startsWith(name)) matches.push({ row, name: n });
  }

  if (matches.length === 1) return matches[0];
  if (matches.length > 1) {
    console.error(
      `Ambiguous name '${name}', matches: ${matches.map((m) => m.name).join(", ")}`
    );
    process.exit(1);
  }

  return null;
}

// --- Tmux detection ---

export async function getTmuxInfo(): Promise<{
  session: string;
  window: string;
  pane: string;
} | null> {
  if (!process.env.TMUX) return null;
  const paneId = process.env.TMUX_PANE;
  try {
    const cmd = ["tmux", "display-message"];
    if (paneId) cmd.push("-t", paneId);
    cmd.push("-p", "#{session_name}:#{window_index}.#{pane_index}");
    const proc = spawn({
      cmd,
      stdout: "pipe",
      stderr: "pipe",
    });
    const output = (await new Response(proc.stdout).text()).trim();
    const code = await proc.exited;
    if (code !== 0) return null;
    const match = output.match(/^(.+):(\d+)\.(\d+)$/);
    if (!match) return null;
    return { session: match[1], window: match[2], pane: match[3] };
  } catch {
    return null;
  }
}
