import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { MAX_TOOL_IMAGE_BYTES } from "../shared/tool-images";
import { MAX_OUTPUT, run } from "./desktop-cli";
import { rasterMime } from "./raster-images";

// Native primitives only. In particular no daemon administration, recording,
// clipboard, browser/CDP, scripts, or arbitrary nested tool dispatch.
const tools = [
  "check_permissions",
  "list_apps",
  "launch_app",
  "list_windows",
  "get_window_state",
  "get_desktop_state",
  "verify_state",
  "bring_to_front",
  "set_window_frame",
  "click",
  "drag",
  "scroll",
  "press_key",
  "type_text",
  "set_value",
  "invoke_menu",
];
const parameters = Type.Object(
  {
    tool: Type.String({ enum: tools }),
    args: Type.Optional(
      Type.Object(
        {},
        {
          additionalProperties: true,
          description: "Driver tool input object.",
        },
      ),
    ),
    describe: Type.Optional(
      Type.Boolean({
        description: "Show this tool's schema without executing it.",
      }),
    ),
  },
  { additionalProperties: false },
);

async function screenshot(path: string) {
  // Only read our own private output file, never paths from app/driver text.
  const file = await stat(path).catch(() => null);
  if (!file?.isFile() || file.size > MAX_TOOL_IMAGE_BYTES) return [];
  const bytes = await readFile(path);
  const mimeType = rasterMime(bytes);
  if (mimeType !== "image/png" && mimeType !== "image/jpeg") return [];
  return [{ type: "image" as const, mimeType, data: bytes.toString("base64") }];
}

export function cuaTool(cli: string, session: string, socketArgs: string[]): ToolDefinition {
  const definition: ToolDefinition<typeof parameters> = {
    name: "cua_driver",
    label: "Cua Driver",
    description: `Control native apps on the Jelly host via Cua Driver. Example: {"tool":"list_windows","args":{"app":"Calculator"}}, then get_window_state with pid and window_id (image attached). Use describe:true for exact platform-specific inputs. Jelly supplies the session. Prefer fresh element tokens over coordinates.`,
    parameters,
    execute: async (_id, { tool, args = {}, describe }, signal) => {
      if (
        !tools.includes(tool) ||
        !args ||
        typeof args !== "object" ||
        Array.isArray(args)
      )
        throw new Error("Expected a supported Cua tool and an input object.");
      const dir = await mkdtemp(join(tmpdir(), "jelly-cua-"));
      try {
        const path = join(dir, "capture.png");
        const result = describe
          ? await run(cli, ["describe", tool], 10_000, signal)
          : await run(
              cli,
              ["call", tool, "--screenshot-out-file", path, ...socketArgs],
              120_000,
              signal,
              JSON.stringify({ ...args, session }),
            );
        const text = [result.stdout, result.stderr]
          .filter(Boolean)
          .join("\n")
          .slice(0, MAX_OUTPUT);
        if (result.code !== 0)
          throw new Error(
            text ||
              `Cua Driver exited with ${result.code}. Check cua-driver status.`,
          );
        return {
          content: [
            { type: "text" as const, text: text || "(no output)" },
            ...(await screenshot(path)),
          ],
          details: {},
        };
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  };
  return definition as ToolDefinition;
}
