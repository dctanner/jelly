import { execFile } from "node:child_process";

export const MAX_OUTPUT = 200_000;

export function run(
  cli: string,
  args: string[],
  timeout = 120_000,
  signal?: AbortSignal,
  input?: string,
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = execFile(
      cli,
      args,
      { timeout, maxBuffer: 32 * 1024 * 1024, encoding: "utf8", signal },
      (error, stdout, stderr) =>
        resolve({
          code: error ? (typeof error.code === "number" ? error.code : 1) : 0,
          stdout: String(stdout ?? ""),
          stderr: String(stderr || error?.message || ""),
        }),
    );
    // Pass desktop text on stdin, never on the process command line.
    child.stdin?.on("error", () => {}); // A rejected command can exit before reading.
    child.stdin?.end(input);
  });
}
