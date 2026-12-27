import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { DesktopStatus } from "../shared/desktop";
import { cuaTool } from "./cua-driver";
import { run } from "./desktop-cli";
import { HttpError } from "./errors";

const candidates = [
  join(homedir(), ".local/bin/cua-driver"),
  "/opt/homebrew/bin/cua-driver",
  "/usr/local/bin/cua-driver",
  "/usr/bin/cua-driver",
];

export interface DesktopOptions {
  platform?: string;
  /** Test fixtures never install or start host services. */
  cuaPath?: string | null;
  startDesktop?: () => Promise<void>;
}

export class Desktop {
  private enabled = false;
  private revision = 0;
  private pending = new Set<Promise<unknown>>();
  private sessions = new Map<string, { cli: string; session: string }>();
  private starting: Promise<void> | null = null;
  private configPath: string;
  private cached: { at: number; status: DesktopStatus } | null = null;
  constructor(
    private dataDir: string,
    private options: DesktopOptions = {},
    private notify: () => void = () => {},
    private reserved: () => boolean = () => false,
    private recoverViewer: () => Promise<void> = async () => {},
  ) {
    this.configPath = join(dataDir, "desktop.json");
    try {
      const saved = JSON.parse(readFileSync(this.configPath, "utf8"));
      // Legacy settings never authorized Cua.
      this.enabled = saved.provider === "cua" && saved.enabled === true;
    } catch {
      this.enabled = false;
    }
  }
  get platform() {
    return this.options.platform ?? process.platform;
  }
  get platformSupported() {
    return this.platform === "darwin" || this.platform === "linux";
  }
  private cli() {
    if (!this.platformSupported) return null;
    if (this.options.cuaPath !== undefined) return this.options.cuaPath;
    return candidates.find((path) => existsSync(path)) ?? null;
  }
  get active() {
    return this.enabled && !!this.cli();
  }
  // Never fall back to another daemon controlling the logged-in desktop.
  private socketArgs(status = false) {
    if (this.platform !== "linux") return [];
    const base = `/run/user/${process.getuid!()}/jelly-cua/driver`;
    return [
      "--socket",
      `${base}.sock`,
      ...(status ? ["--pid-file", `${base}.pid`] : []),
    ];
  }
  private async running(cli: string) {
    const result = await run(cli, ["status", ...this.socketArgs(true)], 5_000);
    return result.code === 0 && /daemon is running/i.test(result.stdout);
  }
  async status(fresh = false): Promise<DesktopStatus> {
    if (!fresh && this.cached && Date.now() - this.cached.at < 3000)
      return this.cached.status;
    const cli = this.cli();
    const [version, daemonRunning] = cli
      ? await Promise.all([run(cli, ["--version"], 5_000), this.running(cli)])
      : ([null, false] as const);
    const status: DesktopStatus = {
      provider: "cua",
      platform: this.platform,
      enabled: this.enabled,
      platformSupported: this.platformSupported,
      installed: !!cli,
      version:
        version?.stdout.match(/cua-driver(?:-rs)?\s+([\w.-]+)/i)?.[1] ?? null,
      daemonRunning,
    };
    this.cached = { at: Date.now(), status };
    return status;
  }
  async configure(input: unknown): Promise<DesktopStatus> {
    const { enabled, provider } = (input ?? {}) as Partial<DesktopStatus>;
    if (typeof enabled !== "boolean")
      throw new HttpError(400, "enabled must be a boolean.");
    if (provider !== "cua" && (enabled || provider !== undefined))
      throw new HttpError(400, "Unknown desktop provider.");
    const cli = this.cli();
    if (enabled && !cli) throw new HttpError(409, "Install Cua Driver first.");
    mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    writeFileSync(
      this.configPath,
      JSON.stringify({ enabled, provider: "cua" }),
      { mode: 0o600 },
    );
    this.enabled = enabled;
    this.revision++;
    this.cached = null;
    this.notify();
    if (enabled && cli && !this.reserved()) await this.ensureDesktop(cli);
    return this.status(true);
  }
  private async start(cli: string) {
    if ((await this.running(cli)) || !this.enabled || this.reserved()) return;
    if (this.options.startDesktop) await this.options.startDesktop();
    else if (this.options.cuaPath === undefined) {
      const setup = resolve(import.meta.dir, "../../scripts/cua/setup.sh");
      const result = await run(
        "/bin/bash",
        [setup, "--ensure", cli, resolve(this.dataDir)],
        35_000,
      );
      if (result.code !== 0)
        throw new HttpError(
          503,
          "Could not start the Jelly desktop. Check the Linux desktop dependencies.",
        );
    }
    for (let i = 0; i < 20; i++) {
      if (await this.running(cli)) {
        this.cached = null;
        return;
      }
      await Bun.sleep(150);
    }
    throw new HttpError(503, "Jelly's desktop did not start.");
  }
  private async ensureDesktop(cli: string) {
    if (this.platform !== "linux") return;
    return (this.starting ??= this.start(cli).finally(() => {
      this.starting = null;
    }));
  }
  private checkAccess(cli: string, revision: number) {
    if (!this.enabled || revision !== this.revision || this.cli() !== cli)
      throw new HttpError(409, "Desktop control changed. Start a new run.");
    if (this.reserved())
      throw new HttpError(
        409,
        "Finish human computer control or sign-in before using desktop tools.",
      );
  }
  private async dispatch<T>(
    cli: string,
    revision: number,
    execute: () => Promise<T>,
  ) {
    // Recovery can drain existing work. Don't enqueue ourselves until it finishes.
    if (this.enabled && this.reserved()) await this.recoverViewer();
    this.checkAccess(cli, revision);
    await this.ensureDesktop(cli);
    this.checkAccess(cli, revision);
    const call = execute();
    this.pending.add(call);
    try {
      return await call;
    } finally {
      this.pending.delete(call);
    }
  }
  async drain() {
    await Promise.allSettled(this.pending);
  }
  async testCua() {
    const cli = this.cli();
    if (!this.enabled || !cli)
      throw new HttpError(409, "Enable Cua Driver first.");
    return this.dispatch(cli, this.revision, async () => {
      const result = await run(
        cli,
        ["call", "check_permissions", ...this.socketArgs()],
        10_000,
        undefined,
        "{}",
      );
      try {
        const report = result.code === 0 && JSON.parse(result.stdout);
        if (
          report &&
          typeof report === "object" &&
          !report.error &&
          (this.platform !== "linux" ||
            (report.x11 === true && report.atspi === true))
        )
          return { ok: true };
      } catch {
        /* Never forward driver output or desktop contents. */
      }
      throw new HttpError(503, "Desktop connection unavailable.");
    });
  }
  async settle(runId: string) {
    const binding = this.sessions.get(runId);
    if (!binding) return;
    this.sessions.delete(runId);
    const { cli, session } = binding;
    await run(
      cli,
      ["call", "end_session", ...this.socketArgs()],
      5_000,
      undefined,
      JSON.stringify({ session }),
    );
  }
  tools(runId?: string): ToolDefinition[] {
    const cli = this.cli();
    if (!this.enabled || !cli) return [];
    const revision = this.revision;
    const session = `jelly-${crypto.randomUUID().slice(0, 13)}`;
    const tool = cuaTool(cli, session, this.socketArgs());
    return [
      {
        ...tool,
        execute: (...args) =>
          this.dispatch(cli, revision, () => {
            args[2]?.throwIfAborted();
            if (runId) this.sessions.set(runId, { cli, session });
            return tool.execute(...args);
          }),
      },
    ];
  }
}
