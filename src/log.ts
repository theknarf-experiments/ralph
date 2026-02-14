// --- Colors ---

export const c = {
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

export function log(msg: string, coloredMsg?: string) {
  console.log(`${c.dim(`[${ts()}]`)} ${coloredMsg ?? msg}`);
}

// --- Text helpers ---

export function shortenPath(path: string): string {
  const prefix = [process.cwd() + "/", "./"].find((p) => path.startsWith(p));
  return prefix ? path.slice(prefix.length) : path;
}

export function summarizeBash(cmd: string): string {
  const trimmed = cmd.trim();
  return trimmed.length > 120 ? trimmed.slice(0, 120) + "..." : trimmed;
}
