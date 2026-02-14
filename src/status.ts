import { openDb } from "./db";
import { c } from "./log";
import { homedir } from "os";

// --- Helpers ---

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function shortenProject(path: string): string {
  const home = homedir();
  if (path.startsWith(home)) return "~" + path.slice(home.length);
  return path;
}

function getProcessTree(pid: number): string[] {
  try {
    const proc = Bun.spawnSync({
      cmd: ["pstree", "-a", "--long", String(pid)],
      stdout: "pipe",
      stderr: "pipe",
    });
    const output = new TextDecoder().decode(proc.stdout).trim();
    if (!output) return [];
    return output.split("\n");
  } catch {
    return [];
  }
}

// --- Status command ---

export function runStatus() {
  const db = openDb();

  const rows = db
    .prepare(
      "SELECT id, pid, project, iterations, started_at, tmux_session, tmux_window, tmux_pane, session_id FROM runs WHERE status = 'running' ORDER BY id"
    )
    .all() as Array<{
    id: number;
    pid: number | null;
    project: string | null;
    iterations: number;
    started_at: string;
    tmux_session: string | null;
    tmux_window: string | null;
    tmux_pane: string | null;
    session_id: string | null;
  }>;

  if (rows.length === 0) {
    console.log("No running Ralph processes.");
    db.close();
    return;
  }

  // Check each PID and mark dead ones as crashed
  const alive: typeof rows = [];
  for (const row of rows) {
    if (row.pid && !isProcessAlive(row.pid)) {
      db.prepare(
        "UPDATE runs SET status = 'crashed', ended_at = datetime('now') WHERE id = ?"
      ).run(row.id);
    } else {
      alive.push(row);
    }
  }

  if (alive.length === 0) {
    console.log("No running Ralph processes.");
    db.close();
    return;
  }

  // Display table
  const header = `${"PID".padEnd(8)}${"Project".padEnd(25)}${"Iter".padEnd(6)}${"Uptime".padEnd(9)}${"Tmux".padEnd(13)}Session`;
  console.log(c.bold(header));

  for (const row of alive) {
    const pid = String(row.pid ?? "?").padEnd(8);
    const project = shortenProject(row.project ?? "?").padEnd(25);
    const iter = String(row.iterations).padEnd(6);

    const startedAt = new Date(row.started_at + "Z");
    const uptimeMin = Math.round((Date.now() - startedAt.getTime()) / 60000);
    const uptime = (
      uptimeMin >= 60
        ? `${Math.floor(uptimeMin / 60)}h${uptimeMin % 60}m`
        : `${uptimeMin}m`
    ).padEnd(9);

    const tmux = row.tmux_session
      ? `${row.tmux_session}:${row.tmux_window ?? "?"}.${row.tmux_pane ?? "?"}`
          .padEnd(13)
      : "-".padEnd(13);

    const session = row.session_id ? row.session_id.slice(0, 8) : "-";

    console.log(`${pid}${project}${iter}${uptime}${tmux}${session}`);

    if (row.pid) {
      const tree = getProcessTree(row.pid);
      for (const line of tree) {
        console.log(c.dim(`  ${line}`));
      }
    }
  }

  db.close();
}
