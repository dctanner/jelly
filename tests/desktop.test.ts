import { afterEach, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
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
function png() {
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    return Buffer.concat([length, Buffer.from(type), data, Buffer.alloc(4)]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(1, 0);
  header.writeUInt32BE(1, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.from([0, 0, 0, 0]))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
/** A fake peekaboo CLI: prints version/permissions and echoes a screenshot path. */
function fakeCli(dir: string) {
  const image = join(dir, "shot.png");
  writeFileSync(image, png());
  const cli = join(dir, "peekaboo");
  writeFileSync(
    cli,
    `#!/bin/sh
case "$1" in
  --version) echo "Peekaboo 4.9.7 (test)";;
  permissions) echo '{"success":true,"data":{"permissions":[{"name":"Accessibility","isGranted":true},{"name":"Screen Recording","isGranted":false,"grantInstructions":"System Settings"}]}}';;
  see) echo '{"success":true,"data":{"screenshot_raw":"${image}"}}';;
  fail) echo "boom" >&2; exit 3;;
  *) echo "args:$*";;
esac
`,
  );
  chmodSync(cli, 0o755);
  return cli;
}

function fakeCua(dir: string) {
  const cli = join(dir, "cua-driver");
  writeFileSync(join(dir, "image"), png());
  writeFileSync(
    cli,
    `#!/bin/sh
case "$1" in
  --version) echo "cua-driver 0.86.0";;
  status) echo "Cua Driver daemon is running";;
  describe) echo "schema:$2";;
  call)
    case "$2" in
      check_permissions) echo '{"x11":true,"private":"not for the UI"}';;
      end_session) cat > "${dir}/ended";;
      get_window_state)
        test "$3" = "--screenshot-out-file" && test "$#" = 4 || exit 9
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

test("Cua is opt-in, exclusive and revocable, including across provider changes", async () => {
  const dir = temp();
  const options = {
    platform: "darwin",
    cliPath: fakeCli(dir),
    cuaPath: fakeCua(dir),
  };
  let reserved = false;
  const desktop = new Desktop(dir, options, undefined, () => reserved);
  expect(desktop.tools()).toEqual([]);
  await expect(
    desktop.configure({ provider: "other", enabled: true }),
  ).rejects.toThrow("Unknown");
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
  expect(new Desktop(dir, { ...options, cuaPath: null }).tools()).toEqual([]);
  const tool = desktop.tools("private-run-id")[0]!;
  const call = (input: unknown) =>
    tool.execute("id", input as never, undefined, undefined, {} as never);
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
  await expect(call({ tool: "click" })).rejects.toThrow("changed");
  await desktop.configure({ enabled: true, provider: "peekaboo" });
  await expect(call({ tool: "click" })).rejects.toThrow("changed");
  await desktop.settle("private-run-id");
  expect(JSON.parse(readFileSync(join(dir, "ended"), "utf8"))).toEqual({
    session: payload.session,
  });
  expect(desktop.tools().map((t) => t.name)).toEqual(["peekaboo"]);
});

test("Linux desktop API tests the enabled daemon without returning sensitive output", async () => {
  const dir = temp();
  const app = await startApp({
    dataDir: dir,
    configDir: join(dir, "config"),
    port: 0,
    desktopOptions: { platform: "linux", cuaPath: fakeCua(dir) },
  });
  try {
    const origin = app.server.url.origin;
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
    expect((await post("permissions")).status).toBe(400);
  } finally {
    await app.close();
  }
});

test("starts disabled with no tools and persists the single on/off switch", async () => {
  const dir = temp();
  const cli = fakeCli(dir);
  const desktop = new Desktop(dir, { platform: "darwin", cliPath: cli });
  expect(desktop.tools()).toEqual([]);
  expect((await desktop.status()).enabled).toBe(false);
  await expect(desktop.configure({ enabled: "yes" })).rejects.toThrow();
  const status = await desktop.configure({ enabled: true });
  expect(status).toMatchObject({
    enabled: true,
    installed: true,
    version: "4.9.7",
    permissions: [
      { name: "Accessibility", granted: true },
      { name: "Screen Recording", granted: false },
    ],
  });
  const restored = new Desktop(dir, { platform: "darwin", cliPath: cli });
  expect((await restored.status()).enabled).toBe(true);
  expect(restored.tools().map((tool) => tool.name)).toEqual(["peekaboo"]);
});

test("missing CLI or non-Mac platform exposes no tools", async () => {
  const dir = temp();
  writeFileSync(join(dir, "desktop.json"), JSON.stringify({ enabled: true }));
  const missing = new Desktop(dir, { platform: "darwin", cliPath: null });
  expect(missing.tools()).toEqual([]);
  expect((await missing.status()).installed).toBe(false);
  const linux = new Desktop(dir, {
    platform: "linux",
    cliPath: fakeCli(dir),
    cuaPath: fakeCua(dir),
  });
  expect(linux.tools()).toEqual([]);
  expect((await linux.status()).platformSupported).toBe(false);
});

test("peekaboo tool passes any arguments and attaches screenshots", async () => {
  const dir = temp();
  const desktop = new Desktop(dir, {
    platform: "darwin",
    cliPath: fakeCli(dir),
  });
  await desktop.configure({ enabled: true });
  const tool = desktop.tools()[0]!;
  const call = (args: string[]) =>
    tool.execute("id", { args } as never, undefined, undefined, {} as never);
  const plain = await call(["click", "--on", "B1"]);
  expect(plain.content).toEqual([
    { type: "text", text: "args:click --on B1\n" },
  ]);
  const shot = await call(["see", "--json"]);
  expect(shot.content[1]).toMatchObject({
    type: "image",
    mimeType: "image/png",
  });
  await expect(call(["fail"])).rejects.toThrow("boom");
});

test("desktop API reads status and toggles the switch", async () => {
  const dir = temp();
  const app = await startApp({
    dataDir: dir,
    configDir: join(dir, "config"),
    port: 0,
  });
  try {
    const origin = app.server.url.origin;
    const bootstrap = await fetch(`${origin}/api/control-session`);
    const cookie = bootstrap.headers.get("set-cookie")!.split(";")[0]!;
    const { csrf } = (await bootstrap.json()) as { csrf: string };
    const headers = {
      cookie,
      "x-jelly-csrf": csrf,
      "content-type": "application/json",
    };
    expect((await fetch(`${origin}/api/desktop`)).status).toBe(401);
    const status = await (
      await fetch(`${origin}/api/desktop`, { headers })
    ).json();
    expect(status).toMatchObject({ enabled: false, installed: false });
    const next = await fetch(`${origin}/api/desktop/settings`, {
      method: "POST",
      headers,
      body: JSON.stringify({ enabled: true }),
    });
    expect(next.status).toBe(200);
    expect((await next.json()).enabled).toBe(true);
  } finally {
    await app.close();
  }
});
