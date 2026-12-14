import { assert, describe, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderPoolId,
  RunId,
  ThreadId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import type { PoolThreadLease } from "@t3tools/shared/accountPool";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ProviderPoolService from "../provider/ProviderPoolService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderPoolFailoverWorker from "./ProviderPoolFailoverWorker.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";

const source = ProviderInstanceId.make("account-a");
const target = ProviderInstanceId.make("account-b");
const poolId = ProviderPoolId.make("pool");
const threadId = ThreadId.make("thread");
const runId = RunId.make("run-1");
const original = MessageId.make("user-message");
const selection = { instanceId: source, model: "test-model" };
const resetAt = "2026-11-24T19:40:10.000Z";
const shared = {
  id: threadId,
  projectId: ProjectId.make("test"),
  status: "failed",
  lastErrorClass: "usage_limit",
  usageLimitResetAt: resetAt,
  latestRunId: runId,
  modelSelection: selection,
  activeRunId: null,
  archivedAt: null,
  pendingRuntimeRequest: null,
} satisfies Partial<OrchestrationV2ThreadShell>;

const exercise = Effect.fn("test.poolFailover")(function* (
  options: {
    readonly run?: Partial<OrchestrationV2Run>;
    readonly shell?: Partial<OrchestrationV2ThreadShell>;
    readonly afterSelection?: Partial<OrchestrationV2ThreadShell>;
    readonly duplicate?: boolean;
    readonly receipt?: boolean;
    readonly reject?: boolean;
    readonly enabled?: boolean;
    readonly exhausted?: boolean;
  } = {},
) {
  const done = yield* Deferred.make<void>();
  const commands: OrchestrationV2ServerCommand[] = [];
  const limits: ProviderInstanceId[] = [];
  const releases: Array<PoolThreadLease | undefined> = [];
  const requests: ProviderPoolService.ResolvePoolSelectionInput[] = [];
  const event = {
    type: "run.updated",
    payload: {
      id: runId,
      threadId,
      userMessageId: original,
      status: "failed",
      modelSelection: selection,
      ...options.run,
    },
  } as OrchestrationV2DomainEvent;
  const settings = {
    ...DEFAULT_SERVER_SETTINGS,
    providerPools: {
      [poolId]: {
        driver: ProviderDriverKind.make("antigravity"),
        displayName: "Pool",
        memberInstanceIds: [source, target],
        strategy: "least_used" as const,
        autoFailover: options.enabled ?? true,
        stickyThread: true,
        enabled: true,
      },
    },
  };
  const layer = ProviderPoolFailoverWorker.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(Orchestrator.OrchestratorV2)({
          streamDomainEvents: Stream.fromIterable(
            options.duplicate ? [event, event] : [event],
          ).pipe(Stream.ensuring(Deferred.succeed(done, undefined))),
        }),
        Layer.mock(ThreadManagement.ThreadManagementService)({
          getThreadShell: () =>
            Effect.succeed({
              ...shared,
              ...options.shell,
              ...(requests.length > 0 ? options.afterSelection : {}),
            } as OrchestrationV2ThreadShell),
          hasReceipt: () => Effect.succeed(options.receipt ?? false),
          dispatch: (command) =>
            Effect.gen(function* () {
              commands.push(command);
              if (options.reject)
                return yield* new Orchestrator.OrchestratorDispatchError({
                  commandId: command.commandId,
                  commandType: command.type,
                  cause: "Unsupported continuation",
                });
              return {} as Orchestrator.OrchestratorV2DispatchResult;
            }),
        }),
        Layer.mock(ServerSettings.ServerSettingsService)({ getSettings: Effect.succeed(settings) }),
        Layer.mock(ProviderPoolService.ProviderPoolService)({
          releaseThread: (_, lease) =>
            Effect.sync(() => {
              releases.push(lease);
            }),
          recordUsageLimit: (input) =>
            Effect.sync(() => {
              limits.push(input.instanceId);
            }),
          resolveModelSelection: (input) =>
            Effect.sync(() => {
              requests.push(input);
              return {
                modelSelection: options.exhausted
                  ? selection
                  : { ...selection, instanceId: target },
                poolId,
                switched: !options.exhausted,
              };
            }),
        }),
      ),
    ),
  );
  yield* Deferred.await(done).pipe(Effect.provide(layer));
  return { commands, limits, releases, requests };
});

describe("ProviderPoolFailoverWorker", () => {
  it.effect(
    "deduplicates source events before writing cooldown or dispatching a continuation",
    () =>
      Effect.gen(function* () {
        const result = yield* exercise({ duplicate: true });
        assert.deepEqual(result.limits, [source]);
        assert.lengthOf(result.requests, 1);
        assert.equal(result.requests[0]?.failoverPoolId, poolId);
        assert.lengthOf(result.commands, 1);
        const command = result.commands[0];
        assert.equal(command?.type, "message.dispatch");
        if (command?.type !== "message.dispatch") return;
        assert.equal(command.threadId, threadId);
        assert.equal(command.modelSelection?.instanceId, target);
        assert.equal(command.manualContinuationOfRunId, runId);
        assert.isUndefined(command.usageLimitContinuationOfRunId);
        assert.equal(command.text, "");
        assert.equal(command.commandId, "pool-failover:thread:run-1");
        assert.deepEqual(command.dispatchMode, { type: "start_immediately" });
        assert.isTrue(result.releases.every((release) => release?.messageId === original));
      }),
  );

  it.effect(
    "never restarts an accepted, disabled, stale, snoozed, stopped or policy-limited turn",
    () =>
      Effect.gen(function* () {
        for (const options of [
          { receipt: true },
          { enabled: false },
          { shell: { latestRunId: RunId.make("newer") } },
          { shell: { activeRunId: RunId.make("active") } },
          { shell: { settledOverride: "settled" } },
          { shell: { latestRunStopRequested: true } },
          { shell: { snoozedUntil: DateTime.makeUnsafe("2099-01-01T00:00:00.000Z") } },
          { shell: { modelSelection: { ...selection, instanceId: target } } },
          {
            shell: {
              lastErrorCode: "subscription_sharing_workplace_individual_usage_limit_exceeded",
            },
          },
        ] as const) {
          const result = yield* exercise(options);
          assert.isEmpty(result.limits);
          assert.isEmpty(result.requests);
          assert.isEmpty(result.commands);
        }
      }),
  );

  it.effect("stops on a second failure or when there is no eligible target", () =>
    Effect.gen(function* () {
      for (const options of [
        {
          run: {
            manualContinuationOfRunId: RunId.make("previous"),
            userMessageId: MessageId.make("pool-failover:thread:previous"),
          },
        },
        { exhausted: true },
      ]) {
        const result = yield* exercise(options);
        assert.deepEqual(result.limits, [source]);
        assert.isEmpty(result.commands);
        assert.deepEqual(
          result.releases.map((lease) => lease?.instanceId),
          [source],
        );
      }
    }),
  );

  it.effect(
    "releases the reserved account on a race or dispatch rejection without a second attempt",
    () =>
      Effect.gen(function* () {
        for (const reject of [false, true]) {
          const result = yield* exercise({
            reject,
            duplicate: true,
            afterSelection: reject ? {} : { latestRunId: RunId.make("intervening") },
          });
          assert.lengthOf(result.requests, 1);
          assert.lengthOf(result.commands, reject ? 1 : 0);
          const targetReleases = result.releases.filter((lease) => lease?.instanceId === target);
          assert.deepEqual(targetReleases, [
            { instanceId: target, messageId: MessageId.make("pool-failover:thread:run-1") },
          ]);
        }
      }),
  );

  it.effect("releases interrupted and rolled-back turns but never a running one", () =>
    Effect.gen(function* () {
      for (const status of [
        "interrupted",
        "rolled_back",
        "cancelled",
        "completed",
        "running",
      ] as const) {
        const result = yield* exercise({ run: { status } });
        assert.deepEqual(
          result.releases,
          status === "running" ? [] : [{ instanceId: source, messageId: original }],
        );
        assert.isEmpty(result.commands);
      }
    }),
  );
});
