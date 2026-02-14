import { openDb, findRunByName } from "./db";
import { c } from "./log";
import { homedir } from "os";

interface EventRow {
  id: number;
  run_id: number;
  iteration: number;
  timestamp: string;
  type: string;
  detail: string | null;
}

function colorForType(type: string): (s: string) => string {
  switch (type) {
    case "edit": case "write": return c.yellow;
    case "bash": return c.magenta;
    case "grep": return c.cyan;
    case "task": return c.boldCyan;
    case "test_pass": case "build_ok": case "check_pass": return c.green;
    case "test_fail": case "build_fail": case "check_fail": return c.boldRed;
    case "text": case "read": case "glob": return c.dim;
    default: return c.bold;
  }
}

function shortenProject(path: string): string {
  const home = homedir();
  if (path.startsWith(home)) return "~" + path.slice(home.length);
  return path;
}

function printEvent(event: EventRow) {
  const time = event.timestamp.split(" ")[1] ?? event.timestamp;
  const color = colorForType(event.type);
  const type = color(event.type.padEnd(16));
  const detail = event.detail ?? "";
  console.log(`${c.dim(time)}  ${type} ${detail}`);
}

export async function runLogs(
  name: string | undefined,
  opts: { follow?: boolean }
) {
  const db = openDb();
  const match = findRunByName(db, name);

  if (!match) {
    console.error(name ? `No run matching '${name}'` : "No runs found");
    db.close();
    process.exit(1);
  }

  const { row, name: fullName } = match;

  // Header
  const project = row.project ? shortenProject(row.project) : "?";
  console.log(c.bold(`=== ${fullName} (run #${row.id}) ===`));
  console.log(
    `${c.dim("Status:")} ${row.status}  ${c.dim("PID:")} ${row.pid ?? "?"}  ${c.dim("Project:")} ${project}`
  );
  console.log(
    `${c.dim("Started:")} ${row.started_at}  ${c.dim("Iterations:")} ${row.iterations}`
  );
  console.log("");

  // Show existing events
  const events = db
    .prepare("SELECT id, run_id, iteration, timestamp, type, detail FROM events WHERE run_id = ? ORDER BY id")
    .all(row.id) as EventRow[];

  for (const event of events) {
    printEvent(event);
  }

  if (!opts.follow) {
    db.close();
    return;
  }

  // Follow mode — poll for new events
  let lastId = events.length > 0 ? events[events.length - 1].id : 0;

  while (true) {
    await Bun.sleep(1000);

    const newEvents = db
      .prepare(
        "SELECT id, run_id, iteration, timestamp, type, detail FROM events WHERE run_id = ? AND id > ? ORDER BY id"
      )
      .all(row.id, lastId) as EventRow[];

    for (const event of newEvents) {
      printEvent(event);
      lastId = event.id;
    }

    // Stop following when run ends
    const current = db
      .prepare("SELECT status FROM runs WHERE id = ?")
      .get(row.id) as { status: string } | null;

    if (!current || current.status !== "running") {
      console.log(c.dim(`\n--- ${fullName} ${current?.status ?? "ended"} ---`));
      break;
    }
  }

  db.close();
}
