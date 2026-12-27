import { afterEach, expect, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Desktop } from "../src/server/desktop";
import { startApp } from "./fixtures/app";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});
function temp() {
  const dir = mkdtempSync(join(tmpdir(), "jelly-desktop-"));
  dirs.push(dir);
  return dir;
}
function fakeCua(dir: string) {
  const cli = join(dir, "cua-driver");
  writeFileSync(
    join(dir, "image"),
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64",
    ),
  );
  writeFileSync(
    cli,
    `#!/bin/sh
printf '%s\\n' "$*" >> '${dir}/calls'
case "$1" in
  --version) echo "cua-driver 0.86.0";;
  status) test ! -f '${dir}/offline' || exit 1; echo "Cua Driver daemon is running";;
  describe) echo "schema:$2";;
  call)
    case "$2" in
      check_permissions) echo '{"x11":true,"atspi":true,"private":"not for the UI"}';;
      end_session) cat > "${dir}/ended";;
      get_window_state)
        test "$3" = "--screenshot-out-file" || exit 9
        printf %s "$4" > "${dir}/last"
        cp "${dir}/image" "$4"
        cat;;
      click) echo "background_unavailable" >&2; exit 1;;
      *) exit 8;;
    esac;;
  *) exit 7;;
esac
`,
    { mode: 0o700 },
  );
  return cli;
}
function invoke(desktop: Desktop, runId = "private-run-id") {
  const tool = desktop.tools(runId)[0]!;
  return (input: unknown) =>
    tool.execute("id", input as never, undefined, undefined, {} as never);
}

test("legacy settings, missing CLI and unsupported platforms never grant Cua access", async () => {
  const dir = temp(),
    cuaPath = fakeCua(dir);
  for (const saved of [
    { enabled: true },
    { enabled: true, provider: "other" },
  ]) {
    writeFileSync(join(dir, "desktop.json"), JSON.stringify(saved));
    const d = new Desktop(dir, { platform: "linux", cuaPath });
    expect(d.tools()).toEqual([]);
    await expect(d.configure(saved)).rejects.toThrow("Unknown");
  }
  writeFileSync(
    join(dir, "desktop.json"),
    JSON.stringify({ enabled: true, provider: "cua" }),
  );
  expect(
    new Desktop(dir, { platform: "darwin", cuaPath: null }).tools(),
  ).toEqual([]);
  expect(
    new Desktop(dir, { platform: "unsupported", cuaPath }).tools(),
  ).toEqual([]);
});

test("Cua tools are scoped to a run, attach only private captures and honor revocation", async () => {
  const dir = temp(),
    options = { platform: "darwin", cuaPath: fakeCua(dir) };
  let reserved = false;
  const desktop = new Desktop(dir, options, undefined, () => reserved);
  expect(desktop.tools()).toEqual([]);
  expect(
    await desktop.configure({ provider: "cua", enabled: true }),
  ).toMatchObject({
    provider: "cua",
    version: "0.86.0",
    daemonRunning: true,
    installed: true,
  });
  expect(new Desktop(dir, options).tools().map((t) => t.name)).toEqual([
    "cua_driver",
  ]);
  const call = invoke(desktop);
  const args = {
    pid: 123,
    query: "literal ' $(echo test)",
    nested: { limit: 5 },
  };
  const result = await call({ tool: "get_window_state", args });
  const payload = JSON.parse((result.content[0] as { text: string }).text);
  expect(payload).toEqual({
    ...args,
    session: expect.stringMatching(/^jelly-/),
  });
  const next = await call({
    tool: "get_window_state",
    args: { session: "other" },
  });
  expect(next.content[0]).toMatchObject({
    text: JSON.stringify({ session: payload.session }),
  });
  expect(result.content[1]).toMatchObject({
    type: "image",
    mimeType: "image/png",
  });
  expect(existsSync(readFileSync(join(dir, "last"), "utf8"))).toBe(false);
  expect(
    (await call({ tool: "click", describe: true })).content[0],
  ).toMatchObject({ text: "schema:click\n" });
  await expect(call({ tool: "click" })).rejects.toThrow(
    "background_unavailable",
  );
  for (const tool of [
    "--socket",
    "browser_cdp",
    "run_script",
    "set_config",
    "clipboard_read",
  ])
    await expect(call({ tool })).rejects.toThrow("supported Cua tool");
  reserved = true;
  await expect(desktop.testCua()).rejects.toThrow("human computer control");
  await expect(call({ tool: "click" })).rejects.toThrow(
    "human computer control",
  );
  reserved = false;
  await desktop.configure({ enabled: false });
  await desktop.configure({ enabled: true, provider: "cua" });
  await expect(call({ tool: "click" })).rejects.toThrow("changed");
  await desktop.settle("private-run-id");
  expect(JSON.parse(readFileSync(join(dir, "ended"), "utf8"))).toEqual({
    session: payload.session,
  });
  expect(readFileSync(join(dir, "calls"), "utf8")).not.toMatch(
    /--socket|literal/,
  );
});

test("Linux recovers offline services once, pins every call and never replays input", async () => {
  const dir = temp(),
    offline = join(dir, "offline");
  let starts = 0;
  const desktop = new Desktop(dir, {
    platform: "linux",
    cuaPath: fakeCua(dir),
    startDesktop: async () => {
      starts++;
      rmSync(offline);
    },
  });
  await desktop.configure({ enabled: true, provider: "cua" });
  writeFileSync(offline, "");
  const call = invoke(desktop);
  await Promise.all([desktop.testCua(), call({ tool: "get_window_state" })]);
  expect(starts).toBe(1);
  await expect(call({ tool: "click" })).rejects.toThrow(
    "background_unavailable",
  );
  await desktop.settle("private-run-id");
  const commands = readFileSync(join(dir, "calls"), "utf8").trim().split("\n");
  expect(commands.filter((l) => l.startsWith("call click"))).toHaveLength(1);
  for (const line of commands.filter((l) => /^(call|status)/.test(l)))
    expect(line).toContain(
      `/run/user/${process.getuid!()}/jelly-cua/driver.sock`,
    );
});

test("a handoff begun during service recovery fences the original action", async () => {
  const dir = temp(),
    offline = join(dir, "offline");
  let reserved = false;
  const desktop = new Desktop(
    dir,
    {
      platform: "linux",
      cuaPath: fakeCua(dir),
      startDesktop: async () => {
        rmSync(offline);
        reserved = true;
      },
    },
    undefined,
    () => reserved,
  );
  await desktop.configure({ enabled: true, provider: "cua" });
  writeFileSync(offline, "");
  await expect(invoke(desktop)({ tool: "click" })).rejects.toThrow(
    "human computer control",
  );
  expect(readFileSync(join(dir, "calls"), "utf8")).not.toContain("call click");
});

test("desktop API protects access, tests the dedicated daemon and returns no private output", async () => {
  const dir = temp();
  const app = await startApp({
    dataDir: dir,
    configDir: join(dir, "config"),
    port: 0,
    desktopOptions: { platform: "linux", cuaPath: fakeCua(dir) },
  });
  try {
    const origin = app.server.url.origin;
    expect((await fetch(`${origin}/api/desktop`)).status).toBe(401);
    const bootstrap = await fetch(`${origin}/api/control-session`);
    const cookie = bootstrap.headers.get("set-cookie")!.split(";")[0]!;
    const { csrf } = await bootstrap.json();
    const post = (path: string, body = {}, token = csrf) =>
      fetch(`${origin}/api/desktop/${path}`, {
        method: "POST",
        headers: {
          cookie,
          "x-jelly-csrf": token,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      });
    expect((await post("test-cua", {}, "invalid")).status).toBe(403);
    expect((await post("test-cua")).status).toBe(409);
    expect(
      (await post("settings", { enabled: true, provider: "cua" })).status,
    ).toBe(200);
    expect(app.service.desktop.tools().map((t) => t.name)).toEqual([
      "cua_driver",
    ]);
    expect(await (await post("test-cua")).json()).toEqual({ ok: true });
    expect((await post("permissions")).status).toBe(404);
  } finally {
    await app.close();
  }
});
