import { resolve } from "path";
import { openDb, findRunByName, isProcessAlive } from "./db";

export async function runRestart(name: string) {
  const db = openDb();
  // Try running first, then any status (allows restarting recently stopped runs)
  const match = findRunByName(db, name, "running") ?? findRunByName(db, name);

  if (!match) {
    console.error(`No process matching '${name}'`);
    db.close();
    process.exit(1);
  }

  const { row, name: fullName } = match;
  const ralphScript = resolve(process.argv[1]);

  // Kill existing process
  if (row.pid && isProcessAlive(row.pid)) {
    console.log(`Stopping ${fullName} (PID ${row.pid})...`);
    process.kill(row.pid, "SIGTERM");

    for (let i = 0; i < 50; i++) {
      if (!isProcessAlive(row.pid)) break;
      await Bun.sleep(100);
    }

    if (isProcessAlive(row.pid)) {
      process.kill(row.pid, 9);
      await Bun.sleep(500);
    }
  }

  // Build restart command
  const parts = [`bun "${ralphScript}" --resume`];
  if (row.hours !== 8) parts.push(`--hours ${row.hours}`);
  if (row.prompt_file !== "PROMPT.md") parts.push(`--prompt "${row.prompt_file}"`);
  const cmd = parts.join(" ");

  if (row.tmux_session !== null) {
    const target = `${row.tmux_session}:${row.tmux_window}.${row.tmux_pane}`;

    // Check if pane still exists
    const check = Bun.spawnSync({
      cmd: ["tmux", "display-message", "-t", target, "-p", ""],
    });

    if (check.exitCode !== 0) {
      console.error(`Tmux pane ${target} no longer exists`);
      console.log(`Run manually:\n  cd "${row.project}" && ${cmd}`);
      db.close();
      process.exit(1);
    }

    Bun.spawnSync({
      cmd: [
        "tmux", "send-keys", "-t", target,
        `cd "${row.project}" && ${cmd}`,
        "Enter",
      ],
    });

    console.log(`Restarted ${fullName} in tmux ${target}`);
  } else {
    console.log(`No tmux pane recorded. Run manually:\n  cd "${row.project}" && ${cmd}`);
  }

  db.close();
}
