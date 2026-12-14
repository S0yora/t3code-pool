import {
  DEFAULT_UNIFIED_SETTINGS,
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderPoolId,
  type ServerProvider,
} from "@t3tools/contracts";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, fakeTimers, render } from "../../../test/render";
import { ProviderPoolsSettings } from "./ProviderPoolsSettings";

const state = vi.hoisted(() => ({
  fetchStatus: vi.fn(),
  update: vi.fn(),
  connection: { httpBaseUrl: "https://pool.invalid" },
}));

vi.mock(import("../../state/session"), async (original) => {
  const Option = await import("effect/Option");
  return {
    ...(await original()),
    usePreparedConnection: (() => Option.some(state.connection)) as never,
  };
});

vi.mock(import("../../lib/poolConnectSync"), async (original) => ({
  ...(await original()),
  fetchEnvironmentPoolEndpoint: state.fetchStatus,
}));

vi.mock(import("../../hooks/useSettings"), async (original) => ({
  ...(await original()),
  useUpdateEnvironmentSettings: () => state.update,
}));

const poolId = ProviderPoolId.make("personal");
const driver = ProviderDriverKind.make("codex");
const providers: ServerProvider[] = [
  "Personal",
  "Work",
  "Travel",
  "Spare 1",
  "Spare 2",
  "Spare 3",
].map((displayName, index) => ({
  instanceId: ProviderInstanceId.make(`codex_${index}`),
  driver,
  displayName,
  enabled: true,
  installed: true,
  version: "1.0",
  status: "ready",
  auth: { status: "authenticated", email: "private@example.test" },
  checkedAt: "2026-07-24T12:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
}));
const initialMembers = providers.slice(0, 3).map((provider) => provider.instanceId);
const pool = {
  driver,
  displayName: "Personal accounts",
  memberInstanceIds: initialMembers,
  strategy: "priority",
  autoFailover: true,
  stickyThread: true,
  enabled: true,
} as const;

function Panel({
  editable = true,
  empty = false,
  sync = false,
}: {
  readonly editable?: boolean;
  readonly empty?: boolean;
  readonly sync?: boolean;
}) {
  const [editor, setEditor] = useState<{ poolId: ProviderPoolId | null } | null>(null);
  return (
    <div className="mx-auto min-h-screen max-w-3xl space-y-6 bg-background p-4 text-foreground">
      <ProviderPoolsSettings
        environmentId={EnvironmentId.make("device")}
        environmentLabel="Device"
        settings={{
          ...DEFAULT_UNIFIED_SETTINGS,
          providerPools: empty ? {} : { [poolId]: pool },
          providerPoolSync: {
            ...DEFAULT_UNIFIED_SETTINGS.providerPoolSync,
            enabled: sync,
          },
        }}
        providers={empty ? [] : providers}
        editable={editable}
        openPoolEditor={(poolId) => setEditor({ poolId })}
        editingPool={editor}
        closePoolEditor={() => setEditor(null)}
      />
    </div>
  );
}

const now = Date.parse("2026-07-24T12:00:00.000Z");

function status() {
  return {
    ok: true,
    data: {
      updatedAtMs: now,
      bundleUpdatedAtMs: null,
      cooldowns: [
        { instanceId: "codex_0", reason: "usage_limit", untilMs: now + 300_000, updatedAtMs: now },
      ],
      activeLeases: { codex_1: 1 },
    },
  };
}

async function setup() {
  state.connection = { httpBaseUrl: "https://pool.invalid" };
  state.update.mockReset().mockImplementation((_patch, callbacks) => callbacks?.onSaved());
  state.fetchStatus.mockReset().mockResolvedValue(status());
  await page.viewport(1100, 900);
  const timers = fakeTimers();
  vi.setSystemTime(now);
  return timers;
}

it("shows only confirmed activity, permits retry on a bad snapshot and clears stale status", async () => {
  using _clock = await setup();
  const waiting = Promise.withResolvers<unknown>();
  state.fetchStatus.mockReturnValueOnce(waiting.promise);
  await using screen = await render(<Panel />);
  const refresh = screen.getByRole("button", { name: "Refresh pool status" });
  await expect.element(refresh).toHaveAttribute("aria-busy", "true");
  expect(screen.container.textContent).not.toContain("ready");
  waiting.resolve({ ok: true, data: { cooldowns: {} } });
  await expect.element(screen.getByText("Couldn't refresh pool status.")).toBeVisible();
  await userEvent.click(refresh);
  await expect.element(screen.getByText(/Active: Work/)).toBeVisible();
  expect(screen.container.textContent).toContain("2/3 ready");
  expect(screen.container.textContent).toContain("Personal · Usage limit reached");
  expect(screen.container.textContent).not.toContain("private@example.test");
  state.fetchStatus.mockRejectedValueOnce(new Error("network"));
  await userEvent.click(refresh);
  await expect.element(screen.getByText("Couldn't refresh pool status.")).toBeVisible();
  expect(screen.container.textContent).not.toContain("Active: Work");
  expect(state.update).not.toHaveBeenCalled();
});

it("limits bulk changes to search matches, keeps order and saves only the edited pool", async () => {
  using _clock = await setup();
  await using screen = await render(<Panel />);
  await userEvent.click(screen.getByRole("button", { name: "Edit", exact: true }));
  const dialog = page.getByRole("dialog");
  await expect
    .element(dialog.getByRole("textbox", { name: "Pool name" }))
    .toHaveValue(pool.displayName);
  await userEvent.click(dialog.getByRole("button", { name: "Move Work up" }));
  const search = dialog.getByRole("searchbox", { name: "Search accounts" });
  await userEvent.fill(search, "spare");
  await userEvent.click(dialog.getByRole("button", { name: "Select matches" }));
  await userEvent.fill(search, "Spare 2");
  await userEvent.click(dialog.getByRole("button", { name: "Clear matches" }));
  await userEvent.fill(search, "does-not-exist");
  await expect.element(dialog.getByText("No matching accounts.")).toBeVisible();
  await userEvent.keyboard("{Enter}");
  expect(state.update).not.toHaveBeenCalled();
  await userEvent.keyboard("{Escape}");
  await expect.element(search).toHaveValue("");
  await expect
    .element(dialog.getByRole("checkbox", { name: "Spare 2" }))
    .toHaveAttribute("aria-checked", "false");
  await userEvent.click(dialog.getByRole("button", { name: "Save changes" }));
  await expect.element(dialog).not.toBeInTheDocument();
  expect(state.update).toHaveBeenCalledExactlyOnceWith(
    {
      providerPools: {
        [poolId]: {
          ...pool,
          memberInstanceIds: ["codex_1", "codex_0", "codex_2", "codex_3", "codex_5"],
        },
      },
    },
    expect.objectContaining({ onFailed: expect.any(Function), onSaved: expect.any(Function) }),
  );
});

it("keeps the edited selection available after a failed save", async () => {
  using _clock = await setup();
  state.update.mockImplementationOnce((_patch, callbacks) => callbacks.onFailed());
  await using screen = await render(<Panel />);
  await userEvent.click(screen.getByRole("button", { name: "Edit", exact: true }));
  const dialog = page.getByRole("dialog");
  await userEvent.click(dialog.getByRole("checkbox", { name: "Work" }));
  await userEvent.click(dialog.getByRole("button", { name: "Save changes" }));
  await expect
    .element(dialog.getByRole("checkbox", { name: "Work" }))
    .toHaveAttribute("aria-checked", "false");
  await userEvent.click(dialog.getByRole("button", { name: "Save changes" }));
  await expect.element(dialog).not.toBeInTheDocument();
  expect(state.update).toHaveBeenCalledTimes(2);
});

it("starts a new pool with ungrouped accounts and fits a narrow dark window", async () => {
  using _clock = await setup();
  await page.viewport(320, 680);
  document.documentElement.classList.add("dark");
  try {
    await using screen = await render(<Panel sync />);
    await expect.element(screen.getByText(/Active: Work/)).toBeVisible();
    expect(screen.container.scrollWidth).toBeLessThanOrEqual(screen.container.clientWidth);
    await userEvent.click(screen.getByRole("button", { name: "Add pool" }));
    const dialog = page.getByRole("dialog");
    await expect
      .element(dialog.getByRole("checkbox", { name: "Work" }))
      .toHaveAttribute("aria-checked", "false");
    await expect
      .element(dialog.getByRole("checkbox", { name: "Spare 1" }))
      .toHaveAttribute("aria-checked", "true");
    const popup = dialog.element();
    expect(popup.scrollWidth).toBeLessThanOrEqual(popup.clientWidth);
    const form = popup.querySelector("form")!;
    expect(form.scrollWidth).toBeLessThanOrEqual(form.clientWidth);
    await userEvent.keyboard("{Escape}");
    expect(state.update).not.toHaveBeenCalled();
  } finally {
    document.documentElement.classList.remove("dark");
  }
});

it("does not fetch an empty pool list or offer write controls to a viewer", async () => {
  using _clock = await setup();
  await using screen = await render(<Panel empty editable={false} />);
  await expect.element(screen.getByText("No pools yet.")).toBeVisible();
  await expect
    .element(screen.getByRole("switch", { name: "Auto-sync via T3 Connect" }))
    .toBeDisabled();
  await expect.element(screen.getByRole("button", { name: "Add pool" })).not.toBeInTheDocument();
  expect(state.fetchStatus).not.toHaveBeenCalled();
});

it("ignores a late response from a previous connection", async () => {
  using _clock = await setup();
  const waiting = Promise.withResolvers<unknown>();
  state.fetchStatus.mockReturnValueOnce(waiting.promise);
  await using screen = await render(<Panel />);
  state.connection = { httpBaseUrl: "https://new-device.invalid" };
  await screen.rerender(<Panel editable={false} />);
  await expect.element(screen.getByText(/Active: Work/)).toBeVisible();
  await act(async () => waiting.resolve({ ok: false }));
  await expect.element(screen.getByText(/Active: Work/)).toBeVisible();
  expect(state.fetchStatus).toHaveBeenCalledTimes(2);
});

it("rechecks once at cooldown expiry without polling healthy pools", async () => {
  using _clock = await setup();
  const first = status();
  const updated = status();
  updated.data.cooldowns = [];
  state.fetchStatus
    .mockResolvedValueOnce({
      ...first,
      data: {
        ...first.data,
        updatedAtMs: now + 298_000,
      },
    })
    .mockResolvedValue(updated);
  await using screen = await render(<Panel />);
  await expect.element(screen.getByText(/Usage limit reached/)).toBeVisible();
  expect(state.fetchStatus).toHaveBeenCalledTimes(1);
  await act(async () => vi.advanceTimersByTimeAsync(2_100));
  expect(state.fetchStatus).toHaveBeenCalledTimes(2);
  expect(screen.container.textContent).toContain("3/3 ready");
  await act(async () => vi.advanceTimersByTimeAsync(60_000));
  expect(state.fetchStatus).toHaveBeenCalledTimes(2);
});
