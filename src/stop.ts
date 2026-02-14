import { openDb, findRunByName, isProcessAlive } from "./db";

export async function runStop(name: string) {
  const db = openDb();
  const match = findRunByName(db, name, "running");

  if (!match) {
    console.error(`No running process matching '${name}'`);
    db.close();
    process.exit(1);
  }

  const { row, name: fullName } = match;

  if (!row.pid) {
    console.error(`No PID recorded for ${fullName}`);
    db.close();
    process.exit(1);
  }

  console.log(`Stopping ${fullName} (PID ${row.pid})...`);

  if (!isProcessAlive(row.pid)) {
    console.log("Process already dead, updating DB");
    db.prepare(
      "UPDATE runs SET status = 'crashed', ended_at = datetime('now') WHERE id = ?"
    ).run(row.id);
    db.close();
    return;
  }

  process.kill(row.pid, "SIGTERM");

  // Wait up to 5s for clean shutdown
  for (let i = 0; i < 50; i++) {
    if (!isProcessAlive(row.pid)) break;
    await Bun.sleep(100);
  }

  if (isProcessAlive(row.pid)) {
    console.log("Process didn't exit, sending SIGKILL");
    process.kill(row.pid, 9);
    await Bun.sleep(500);
  }

  console.log(`Stopped ${fullName}`);
  db.close();
}
