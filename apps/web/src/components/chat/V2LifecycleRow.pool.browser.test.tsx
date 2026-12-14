import {
  ContextHandoffId,
  DEFAULT_UNIFIED_SETTINGS,
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderPoolId,
  ProviderThreadId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2TurnItemStatus,
  type ServerProvider,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { HandoffRow, V2LifecycleRow } from "./V2LifecycleRow";

const state = vi.hoisted(() => ({ providers: [] as ServerProvider[] }));

vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const providers = Atom.family(() => Atom.make(state.providers));
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      settingsValueAtom: Atom.family((id: EnvironmentId) =>
        Atom.make({
          ...DEFAULT_UNIFIED_SETTINGS,
          providerPools: {
            [ProviderPoolId.make("personal")]: {
              driver: ProviderDriverKind.make("codex"),
              displayName: "My pool",
              enabled: id !== "disabled",
              memberInstanceIds: state.providers.slice(0, 2).map((provider) => provider.instanceId),
              strategy: "priority",
              stickyThread: true,
              autoFailover: true,
            },
          },
        }),
      ) as never,
      providersValueAtom: providers as never,
    },
  };
});

const environmentId = EnvironmentId.make("local");
const alpha = ProviderInstanceId.make("codex");
const beta = ProviderInstanceId.make("codex_work");
const other = ProviderInstanceId.make("codex_other");

state.providers = [alpha, beta, other].map((instanceId, index) => ({
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  displayName: ["Personal", "Work", "Other"][index]!,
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

function preview(target: ProviderInstanceId, environment = environmentId) {
  return (
    <HandoffRow
      pending
      environmentId={environment}
      providers={state.providers}
      endpoints={{
        from: [{ instanceId: beta, model: "same-model" }],
        to: { instanceId: target, model: "same-model" },
      }}
    />
  );
}

function event(status: OrchestrationV2TurnItemStatus) {
  return (
    <V2LifecycleRow
      environmentId={environmentId}
      runs={[]}
      onOpenThread={vi.fn()}
      item={{
        id: TurnItemId.make("handoff"),
        type: "handoff",
        threadId: ThreadId.make("thread"),
        runId: null,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        status,
        title: "Provider handoff",
        startedAt: null,
        completedAt: null,
        updatedAt: DateTime.makeUnsafe(0),
        contextHandoffId: ContextHandoffId.make("event"),
        fromProviderThreadIds: [ProviderThreadId.make("original")],
        toProviderThreadId: ProviderThreadId.make("destination"),
        fromProviderInstanceIds: [alpha],
        toProviderInstanceId: beta,
        strategy: "full_thread_summary",
      }}
    />
  );
}

it("does not promote a pool representative to a pending handoff", async () => {
  await using screen = await render(preview(alpha));
  expect(screen.container.textContent).toBe("");
  await screen.rerender(preview(other));
  await expect.element(screen.getByText("Context handoff pending")).toBeVisible();
  await screen.rerender(preview(alpha, EnvironmentId.make("disabled")));
  await expect.element(screen.getByText("Context handoff pending")).toBeVisible();
});

it("shows only the real account change, and preserves failure without claiming context transfer", async () => {
  await page.viewport(320, 620);
  await using screen = await render(
    <>
      {event("completed")}
      {preview(alpha)}
    </>,
  );
  expect(screen.container.textContent).toContain("Personal → Work");
  expect(screen.container.textContent).not.toContain("private@example.test");
  expect(screen.container.textContent).not.toContain("Context handoff");
  expect(screen.getByText("Account switch").elements()).toHaveLength(1);
  await screen.rerender(
    <>
      {event("failed")}
      {preview(alpha)}
    </>,
  );
  await expect.element(screen.getByText("Account switch failed")).toBeVisible();
  expect(screen.container.scrollWidth).toBeLessThanOrEqual(screen.container.clientWidth);
});
