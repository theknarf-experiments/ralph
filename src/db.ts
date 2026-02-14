import { Database } from "bun:sqlite";
import { mkdirSync } from "fs";
import { homedir } from "os";
import { spawn } from "bun";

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
