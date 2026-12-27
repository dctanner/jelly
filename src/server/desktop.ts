import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Type } from "typebox";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type {
  DesktopPermission,
  DesktopProvider,
  DesktopStatus,
} from "../shared/desktop";
import { cuaTool } from "./cua-driver";
import { MAX_OUTPUT, run } from "./desktop-cli";
import { HttpError } from "./errors";
import { rasterMime } from "./raster-images";
import { MAX_TOOL_IMAGE_BYTES } from "../shared/tool-images";

const CANDIDATES = ["/opt/homebrew/bin/peekaboo", "/usr/local/bin/peekaboo"];
const CUA_CANDIDATES = [
  join(homedir(), ".local/bin/cua-driver"),
  "/opt/homebrew/bin/cua-driver",
  "/usr/local/bin/cua-driver",
  "/usr/bin/cua-driver",
];

export interface DesktopOptions {
  platform?: string;
  /** Override CLI discovery (tests). */
  cliPath?: string | null;
  cuaPath?: string | null;
}

export class Desktop {
  private enabled = false;
  private provider: DesktopProvider;
  private pending = new Set<Promise<unknown>>();
  private sessions = new Map<string, { cli: string; session: string }>();
  private configPath: string;
  private cached: { at: number; status: DesktopStatus } | null = null;
  constructor(
    dataDir: string,
    private options: DesktopOptions = {},
    private notify: () => void = () => {},
    private reserved: () => boolean = () => false,
  ) {
    this.configPath = join(dataDir, "desktop.json");
    this.provider = this.platform === "darwin" ? "peekaboo" : "cua";
    try {
      const saved = JSON.parse(readFileSync(this.configPath, "utf8"));
      // An old enabled flag only ever authorized Peekaboo, even on Linux.
      const provider =
        saved.provider === undefined ? "peekaboo" : saved.provider;
      if (provider === "peekaboo" || provider === "cua") {
        this.provider = provider;
        this.enabled = saved.enabled === true;
      }
    } catch {
      this.enabled = false;
    }
  }
  get platform() {
    return this.options.platform ?? process.platform;
  }
  get platformSupported() {
    return (
      this.platform === "darwin" ||
      (this.provider === "cua" && this.platform === "linux")
    );
  }
  cli(): string | null {
    if (this.provider === "cua") {
      if (this.options.cuaPath !== undefined) return this.options.cuaPath;
      return CUA_CANDIDATES.find((path) => existsSync(path)) ?? null;
    }
    if (this.options.cliPath !== undefined) return this.options.cliPath;
    return CANDIDATES.find((path) => existsSync(path)) ?? null;
  }
  get active() {
    return this.enabled && this.platformSupported && !!this.cli();
  }
  async status(fresh = false): Promise<DesktopStatus> {
    if (!fresh && this.cached && Date.now() - this.cached.at < 3000)
      return this.cached.status;
    const cli = this.platformSupported ? this.cli() : null;
    const provider = this.provider;
    let daemonRunning: boolean | undefined;
    let version: string | null = null;
    let permissions: DesktopPermission[] = [];
    if (cli && provider === "cua") {
      const [v, daemon] = await Promise.all([
        run(cli, ["--version"], 10_000),
        run(cli, ["status"], 10_000),
      ]);
      version = v.stdout.match(/cua-driver(?:-rs)?\s+([\w.-]+)/i)?.[1] ?? null;
      daemonRunning =
        daemon.code === 0 && /daemon is running/i.test(daemon.stdout);
    } else if (cli) {
      const [v, p] = await Promise.all([
        run(cli, ["--version"], 10_000),
        run(cli, ["permissions", "--json"], 15_000),
      ]);
      version = v.stdout.match(/Peekaboo\s+([\w.-]+)/)?.[1] ?? null;
      try {
        const rows = JSON.parse(p.stdout)?.data?.permissions;
        if (Array.isArray(rows))
          permissions = rows.map((row: Record<string, unknown>) => ({
            name: String(row.name),
            granted: row.isGranted === true,
            instructions:
              typeof row.grantInstructions === "string"
                ? row.grantInstructions
                : undefined,
          }));
      } catch {
        /* Unknown permissions are shown as empty. */
      }
    }
    if (provider !== this.provider) return this.status();
    const status: DesktopStatus = {
      provider,
      platform: this.platform,
      daemonRunning,
      enabled: this.enabled,
      platformSupported: this.platformSupported,
      installed: !!cli,
      version,
      permissions,
    };
    this.cached = { at: Date.now(), status };
    return status;
  }
  async configure(input: unknown): Promise<DesktopStatus> {
    // A pre-provider client can turn off access, but only opt in to Peekaboo.
    const { enabled, provider = enabled ? "peekaboo" : this.provider } =
      (input ?? {}) as Partial<DesktopStatus>;
    if (typeof enabled !== "boolean")
      throw new HttpError(400, "enabled must be a boolean.");
    if (provider !== "peekaboo" && provider !== "cua")
      throw new HttpError(400, "Unknown desktop provider.");
    mkdirSync(join(this.configPath, ".."), { recursive: true, mode: 0o700 });
    writeFileSync(this.configPath, JSON.stringify({ enabled, provider }), {
      mode: 0o600,
    });
    this.provider = provider;
    this.enabled = enabled;
    this.cached = null;
    this.notify();
    return this.status(true);
  }
  async requestPermissions(): Promise<DesktopStatus> {
    if (this.provider !== "peekaboo" || !this.platformSupported)
      throw new HttpError(
        400,
        "Permission requests require Peekaboo on macOS.",
      );
    const cli = this.cli();
    if (cli)
      for (const kind of ["accessibility", "screen-recording"])
        await run(cli, ["permissions", "request", kind], 30_000);
    return this.status(true);
  }
  async drain() {
    await Promise.allSettled(this.pending);
  }
  async testCua() {
    const cli = this.cli();
    if (!this.active || this.provider !== "cua" || !cli)
      throw new HttpError(409, "Enable Cua Driver first.");
    if (this.reserved())
      throw new HttpError(409, "Finish human computer control or sign-in before using desktop tools.");
    try {
      const result = await run(
        cli,
        ["call", "check_permissions"],
        10_000,
        undefined,
        "{}",
      );
      const report = result.code === 0 && JSON.parse(result.stdout);
      if (report && typeof report === "object" && !report.error)
        return { ok: true };
    } catch {
      // Do not forward raw CLI diagnostics, paths or desktop contents to the UI.
    }
    throw new HttpError(
      503,
      "Cua Driver check failed. Run cua-driver doctor on the host.",
    );
  }
  async settle(runId: string) {
    const binding = this.sessions.get(runId);
    if (!binding) return;
    this.sessions.delete(runId);
    const { cli, session } = binding;
    // Best effort: the daemon may already be offline. Never reuse this label.
    await run(
      cli,
      ["call", "end_session"],
      5_000,
      undefined,
      JSON.stringify({ session }),
    );
  }
  tools(runId?: string): ToolDefinition[] {
    if (!this.active) return [];
    const provider = this.provider;
    const cli = this.cli()!;
    // One-shot CLI calls lose accessibility snapshots without a shared label.
    // Use a fresh public alias, not the internal Jelly run/agent identifier.
    const session = `jelly-${crypto.randomUUID().slice(0, 13)}`;
    const tool =
      provider === "cua" ? cuaTool(cli, session) : this.peekabooTool(cli);
    return [
      {
        ...tool,
        execute: async (...args) => {
          if (!this.enabled || this.provider !== provider || this.cli() !== cli)
            throw new Error("Desktop control changed. Start a new run.");
          if (this.reserved())
            throw new Error(
              "Finish human computer control or sign-in before using desktop tools.",
            );
          if (provider === "cua" && runId)
            this.sessions.set(runId, { cli, session });
          const call = tool.execute(...args);
          this.pending.add(call);
          try {
            return await call;
          } finally {
            this.pending.delete(call);
          }
        },
      },
    ];
  }
  private peekabooTool(cli: string): ToolDefinition {
    return {
      name: "peekaboo",
      label: "Mac",
      description:
        'Control this Mac with the Peekaboo CLI (full access). Pass the CLI arguments, e.g. ["see","--app","Notes","--json"], ["click","--on","B3"], ["type","hello"], ["press","cmd+s"], ["app","launch","Safari"]. Run ["learn"] for the full guide. Screenshots produced by the command are attached.',
      parameters: Type.Object({
        args: Type.Array(Type.String(), {
          minItems: 1,
          description: "Arguments passed to the peekaboo CLI.",
        }),
      }),
      execute: async (_id, input: { args: string[] }, signal) => {
        const result = await run(cli, input.args, 120_000, signal);
        const text = [
          result.stdout,
          result.stderr && `stderr:\n${result.stderr}`,
        ]
          .filter(Boolean)
          .join("\n")
          .slice(0, MAX_OUTPUT);
        const images = screenshots(result.stdout);
        if (result.code !== 0 && !images.length)
          throw new Error(text || `peekaboo exited with ${result.code}`);
        return {
          content: [
            { type: "text" as const, text: text || "(no output)" },
            ...images,
          ],
          details: {},
        };
      },
    } as ToolDefinition;
  }
}

function screenshots(stdout: string) {
  let data: unknown;
  try {
    data = JSON.parse(stdout);
  } catch {
    return [];
  }
  const paths = new Set<string>();
  const visit = (value: unknown, key = "") => {
    if (typeof value === "string") {
      if (
        /^(screenshot_raw|screenshot_annotated|screenshotPath|path)$/.test(
          key,
        ) &&
        /\.(png|jpe?g)$/i.test(value)
      )
        paths.add(value);
    } else if (Array.isArray(value)) value.forEach((item) => visit(item, key));
    else if (value && typeof value === "object")
      for (const [k, v] of Object.entries(value)) visit(v, k);
  };
  visit(data);
  const images = [];
  for (const path of [...paths].slice(0, 2)) {
    try {
      const bytes = readFileSync(path);
      const mimeType = rasterMime(bytes);
      if (
        (mimeType === "image/png" || mimeType === "image/jpeg") &&
        bytes.length <= MAX_TOOL_IMAGE_BYTES
      )
        images.push({
          type: "image" as const,
          mimeType,
          data: bytes.toString("base64"),
        });
    } catch {
      /* Missing screenshot files are ignored. */
    }
  }
  return images;
}
