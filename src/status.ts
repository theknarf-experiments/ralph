import { openDb, isProcessAlive } from "./db";
import { c } from "./log";
import { generateName } from "./names";
import { homedir } from "os";

function shortenProject(path: string): string {
  const home = homedir();
  if (path.startsWith(home)) return "~" + path.slice(home.length);
  return path;
}

// --- Process tree ---

interface ProcNode {
  pid: number;
  args: string;
  children: ProcNode[];
}

function getProcessTree(rootPid: number): ProcNode | null {
  try {
    const result = Bun.spawnSync({
      cmd: ["ps", "-e", "-o", "pid=", "-o", "ppid=", "-o", "args="],
      stdout: "pipe",
      stderr: "pipe",
    });
    const output = new TextDecoder().decode(result.stdout).trim();
    if (!output) return null;

    const info = new Map<number, { ppid: number; args: string }>();
    const childMap = new Map<number, number[]>();

    for (const line of output.split("\n")) {
      const m = line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/);
      if (!m) continue;
      const pid = parseInt(m[1]);
      const ppid = parseInt(m[2]);
      const args = m[3].trim();
      // Skip kernel threads (shown as [name] in ps)
      if (args.startsWith("[") && args.endsWith("]")) continue;
      info.set(pid, { ppid, args });
      if (!childMap.has(ppid)) childMap.set(ppid, []);
      childMap.get(ppid)!.push(pid);
    }

    if (!info.has(rootPid)) return null;

    function build(pid: number): ProcNode {
      const children: ProcNode[] = [];
      for (const childPid of childMap.get(pid) ?? []) {
        if (info.has(childPid)) children.push(build(childPid));
      }
      return { pid, args: info.get(pid)!.args, children };
    }

    return build(rootPid);
  } catch {
    return null;
  }
}

function truncateArgs(args: string, maxLen: number = 80): string {
  if (args.length <= maxLen) return args;
  return args.slice(0, maxLen) + "...";
}

function printTree(
  node: ProcNode,
  prefix: string = "",
  isLast: boolean = true,
  isRoot: boolean = true
) {
  const connector = isRoot ? "" : isLast ? "└─ " : "├─ ";
  const pidStr = String(node.pid);
  const args = truncateArgs(node.args);
  console.log(c.dim(`  ${prefix}${connector}${pidStr} ${args}`));

  const childPrefix = isRoot ? "" : prefix + (isLast ? "   " : "│  ");
  for (let i = 0; i < node.children.length; i++) {
    printTree(node.children[i], childPrefix, i === node.children.length - 1, false);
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
  const header = `${"Name".padEnd(18)}${"PID".padEnd(8)}${"Project".padEnd(25)}${"Iter".padEnd(6)}${"Uptime".padEnd(9)}${"Tmux".padEnd(13)}Session`;
  console.log(c.bold(header));

  for (const row of alive) {
    const name = generateName(row.id).padEnd(18);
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

    console.log(`${name}${pid}${project}${iter}${uptime}${tmux}${session}`);

    if (row.pid) {
      const tree = getProcessTree(row.pid);
      if (tree) printTree(tree);
    }
  }

  db.close();
}
