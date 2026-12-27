await import("./dom");
import { test, expect, afterEach } from "bun:test";
const { render, screen, fireEvent, waitFor, cleanup } =
  await import("@testing-library/react");
import {
  ChromeConnection,
  type ChromeStatus,
} from "../src/client/ChromeConnection";
import { InterventionCard } from "../src/client/InterventionCard";
import { Settings } from "../src/client/Settings";
import { AgentDetails } from "../src/client/App";
import type { Snapshot, Intervention, AgentRecord } from "../src/shared/types";
const originalFetch = globalThis.fetch;
afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
});
const login = {
  id: "handoff",
  agentId: "agent",
  runId: "run",
  kind: "browser_login",
  status: "pending",
  payload: { url: "https://example.com", reason: "Sign in" },
  result: null,
  createdAt: "",
  expiresAt: "",
} as Intervention;
function transport(task: ChromeStatus["task"] = null) {
  const calls: { path: string; body: any }[] = [];
  globalThis.fetch = (async (path: string, init?: RequestInit) => {
    calls.push({
      path,
      body: init?.body ? JSON.parse(String(init.body)) : null,
    });
    if (path.includes("control-session"))
      return Response.json({ csrf: "fixture" });
    if (path.endsWith("/desktop"))
      return Response.json({ provider: "cua", platform: "linux", enabled: true,
        installed: true, platformSupported: true, daemonRunning: true });
    if (path.includes("/chrome?"))
      return Response.json({
        selectedProfile: "global",
        profiles: [
          {
            id: "global",
            generation: "global-generation",
            connected: true,
            desktopAvailable: true,
          },
          {
            id: "pinned",
            generation: "pinned-generation",
            connected: true,
            desktopAvailable: true,
          },
        ],
        task: path.includes("agentId=agent") ? task : null,
      });
    if (path.endsWith("/chrome/share"))
      return Response.json({
        status: "idle",
        owned: false,
        generation: 0,
        profile: null,
        agentId: null,
        error: null,
      });
    return Response.json({ ok: true });
  }) as typeof fetch;
  return calls;
}
const task = {
  profile: "pinned",
  connected: true,
  humanUsing: true,
  paused: false,
  pauseState: "active",
  tabs: ["tab"],
  active: "tab",
  handoff: "handoff",
} as NonNullable<ChromeStatus["task"]>;
const data = {
  config: { mode: "auto", selectedModel: "gpt-5.4", effort: "high" },
  selectedAgentId: null,
  instance: { id: "instance" },
  projects: [],
  agents: [],
} as unknown as Snapshot;

test("Connected Chrome configuration has no site restrictions, only a profile and shared computer entry", async () => {
  const calls = transport(task);
  render(
    <ChromeConnection
      data={{ ...data, selectedAgentId: "agent" }}
      refresh={async () => {}}
    />,
  );
  await screen.findByText("Advanced session settings");
  for (const name of [
    /^Pause$/,
    /^Resume$/,
    /Disconnect/,
    /Open in Chrome/,
    /deliverable/,
    /Retain for/,
    /VNC/,
  ])
    expect(screen.queryByRole("button", { name })).toBeNull();
  fireEvent.change(screen.getByLabelText("Chrome profile"), {
    target: { value: "global" },
  });
  expect(screen.queryByLabelText("Site access")).toBeNull();
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.getByText(/All websites are accessible by default/)).toBeTruthy();
  fireEvent.click(
    screen.getByRole("button", { name: "Save Chrome profile" }),
  );
  await waitFor(() =>
    expect(
      calls.find((c) => c.path.endsWith("/chrome/settings"))?.body,
    ).toEqual({
      chromeProfile: "global",
    }),
  );
  expect(screen.queryByLabelText("Browser target")).toBeNull();
  expect(screen.getByRole("button", { name: "Chrome viewer" })).toBeTruthy();
});

test("Done remains available for disconnected/stale human-use and sends the bound request ID without secrets", async () => {
  const calls = transport({
    ...task,
    connected: false,
    pauseState: "disconnected",
  });
  const { container } = render(
    <InterventionCard item={login} onChange={() => {}} />,
  );
  expect(container.querySelector(".chat-form-card")).toBeTruthy();
  expect(container.querySelector('input[type="password"]')).toBeNull();
  expect(screen.getByText(/Other browser work may continue/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Open in Chrome" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Done" }));
  await waitFor(() =>
    expect(calls.find((c) => c.path.endsWith("/chrome/done"))?.body).toEqual({
      agentId: "agent",
      handoff: "handoff",
    }),
  );
  expect(calls.some((c) => /chrome\/(pause|resume|focus)/.test(c.path))).toBe(
    false,
  );
  expect(calls.some((c) => c.path.includes("/desktop"))).toBe(false);
});

test("a stale sign-in card surfaces the identity conflict without marking a newer request complete", async () => {
  transport();
  const base = globalThis.fetch;
  globalThis.fetch = (async (path, init) =>
    String(path).endsWith("/chrome/done")
      ? Response.json(
          { error: "This browser request is no longer current." },
          { status: 409 },
        )
      : base(path, init)) as typeof fetch;
  render(<InterventionCard item={login} onChange={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "Done" }));
  await screen.findByText("This browser request is no longer current.");
  expect(screen.getByRole("button", { name: "Done" })).toBeTruthy();
});

test("Computer control opens only Cua and never requests the Chrome viewer", async () => {
  const calls = transport();
  render(<Settings data={data} theme="system" setTheme={() => {}} onClose={() => {}} refresh={async () => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "Computer control" }));
  await screen.findByText("Dedicated desktop");
  expect(screen.getByRole("switch", { name: "Let agents control the desktop" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
  await waitFor(() => expect(calls.some(c => c.path.endsWith("/desktop/test-cua"))).toBe(true));
  expect(calls.some(c => c.path.includes("/chrome"))).toBe(false);
  expect(screen.queryByText(/cleanup/i)).toBeNull();
});

test("global Settings and agent menu open the same Chrome viewer with correct profile context", async () => {
  for (const entry of ["global", "agent", "browser-settings"] as const) {
    const calls = transport(task);
    if (entry === "global")
      render(
        <Settings
          data={data}
          theme="system"
          setTheme={() => {}}
          onClose={() => {}}
          refresh={async () => {}}
        />,
      );
    else if (entry === "agent")
      render(
        <AgentDetails
          agent={
            {
              id: "agent",
              name: "Agent",
              status: "idle",
              color: "#123456",
            } as AgentRecord
          }
          projects={[]}
          connected
          running={false}
          archiving={false}
          refreshing={false}
          canCompact={false}
          onFreshSession={() => {}}
          onClose={() => {}}
          onUpload={() => {}}
          onMove={() => {}}
          onArchive={() => {}}
          onSaved={() => {}}
        />,
      );
    else render(<ChromeConnection data={data} refresh={async () => {}} />);
    if (entry === "global") fireEvent.click(screen.getByRole("button", { name: "Connected Chrome" }));
    fireEvent.click(screen.getByRole("button", { name: "Chrome viewer" }));
    await screen.findByRole("dialog", { name: "Chrome viewer" });
    await waitFor(() =>
      expect(
        (
          screen.getByRole("button", {
            name: "Take control",
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(false),
    );
    expect(screen.getByText(/Browser agents may continue/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Take control" }));
    await waitFor(() =>
      expect(calls.find((c) => c.path.endsWith("/take"))?.body).toEqual(
        entry === "agent"
          ? {
              agentId: "agent",
              profile: "pinned",
              profileGeneration: "pinned-generation",
            }
          : { profile: "global", profileGeneration: "global-generation" },
      ),
    );
    expect(calls.some((c) => /\/desktop|\/computer\/start/.test(c.path))).toBe(
      false,
    );
    cleanup();
  }
});

test("packaged popup has no human pause control and ignores stale reads during explicit Disconnect", async () => {
  const root = document.createElement("div");
  root.innerHTML =
    '<p id="status"></p><ul id="tasks"></ul><button id="connect"></button><button id="disconnect"></button>';
  document.body.append(root);
  let release!: () => void;
  const stale = new Promise<void>((r) => {
    release = r;
  });
  const script = await Bun.file(
    `${import.meta.dir}/../extensions/chrome/popup.js`,
  ).text();
  try {
    new Function("chrome", "document", "setInterval", script)(
      {
        runtime: {
          sendMessage: async ({ action }: { action: string }) => {
            if (action === "status") {
              await stale;
              return { connected: true };
            }
            return { optedOut: true };
          },
        },
      },
      document,
      () => 0,
    );
    fireEvent.click(document.getElementById("disconnect")!);
    await waitFor(() =>
      expect(root.querySelector("#status")!.textContent).toContain(
        "automatic connection is off",
      ),
    );
    release();
    await Bun.sleep(10);
    expect(root.querySelector("#status")!.textContent).toContain(
      "automatic connection is off",
    );
    const html = await Bun.file(
      `${import.meta.dir}/../extensions/chrome/popup.html`,
    ).text();
    expect(html).not.toContain('id="pause"');
    expect(html).toContain("Human use does not pause");
  } finally {
    release();
    root.remove();
  }
});

const recovery: Intervention = {
  ...login, id: "recovery", kind: "browser_recovery",
  payload: { binding: {
    agent: "agent", run: "run", authorityRun: "run", session: "exact-session",
    profile: "exact-profile", generation: "old-generation", pairedGeneration: "new-generation",
    revision: 4, pauseState: "paused", lost: true,
  } },
};

test("recovery card makes no approval on render; only explicit confirmation sends the displayed binding", async () => {
  const calls: { path: string; body: any }[] = [];
  let acknowledge!: () => void;
  globalThis.fetch = (async (path: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ path, body });
    if (path.includes("control-session")) return Response.json({ csrf: "fixture" });
    await new Promise<void>(resolve => { acknowledge = resolve; });
    return Response.json({ ...recovery, status: "completed", result: { status: "approved_closed", disposition: "retired_lost_session" } });
  }) as typeof fetch;
  render(<InterventionCard item={recovery} onChange={() => {}} />);
  expect(calls).toHaveLength(0);
  expect(screen.getByText(/old tabs may remain and cannot be reused/)).toBeTruthy();
  expect(screen.getByText("exact-session")).toBeTruthy();
  expect(screen.queryByRole("textbox")).toBeNull();
  const confirm = screen.getByRole("button", { name: "Confirm session retirement" });
  fireEvent.click(confirm);
  await waitFor(() => expect(calls.some(c => c.path.endsWith("confirm-browser-recovery"))).toBe(true));
  expect(screen.getByRole("button", { name: "Awaiting cleanup…" }).hasAttribute("disabled")).toBe(true);
  expect(screen.queryByText("Browser recovery completed")).toBeNull();
  expect(calls.find(c => c.path.endsWith("confirm-browser-recovery"))?.body).toEqual({ binding: recovery.payload.binding });
  acknowledge();
  await screen.findByText("Browser recovery completed");
  expect(calls.filter(c => c.path.endsWith("confirm-browser-recovery"))).toHaveLength(1);
});

test("recovery rejection and stale confirmation do not claim completed closure", async () => {
  for (const reject of [true, false]) {
    const calls: string[] = [];
    globalThis.fetch = (async (path: string) => {
      calls.push(path);
      if (path.includes("control-session")) return Response.json({ csrf: "fixture" });
      return reject ? Response.json({ ok: true }) : Response.json({ error: "This request is stale." }, { status: 409 });
    }) as typeof fetch;
    render(<InterventionCard item={{ ...recovery, payload: { binding: { ...(recovery.payload.binding as object), lost: false } } }} onChange={() => {}} />);
    expect(screen.getByText(/Chrome must acknowledge cleanup/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: reject ? "Reject recovery" : "Confirm session retirement" }));
    if (reject) {
      await screen.findByText("Browser recovery denied");
      expect(calls.some(c => c.endsWith("/deny"))).toBe(true);
      expect(calls.some(c => c.endsWith("confirm-browser-recovery"))).toBe(false);
    } else {
      await screen.findByText("This request is stale.");
      expect(screen.getByRole("button", { name: "Confirm session retirement" }).hasAttribute("disabled")).toBe(false);
    }
    expect(screen.queryByText("Browser recovery completed")).toBeNull();
    cleanup();
  }
});
