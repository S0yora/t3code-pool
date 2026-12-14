import {
  CommandId,
  MessageId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadShell,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import { findPoolForInstance } from "@t3tools/shared/accountPool";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import { classifyCodexManagedError } from "../provider/CodexManagedErrors.ts";
import * as ProviderPoolService from "../provider/ProviderPoolService.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";

const FAILOVER_WINDOW_MS = 10 * 60_000;
type Attempt = { readonly runId: RunId; readonly atMs: number };
type History = ReadonlyMap<ThreadId, ReadonlyArray<Attempt>>;

function canContinue(
  thread: OrchestrationV2ThreadShell,
  run: OrchestrationV2Run,
  nowMs: number,
): boolean {
  return (
    thread.status === "failed" &&
    thread.lastErrorClass === "usage_limit" &&
    !classifyCodexManagedError(thread.lastErrorCode) &&
    thread.latestRunId === run.id &&
    thread.activeRunId === null &&
    !thread.latestRunStopRequested &&
    thread.modelSelection.instanceId === run.modelSelection.instanceId &&
    thread.modelSelection.model === run.modelSelection.model &&
    thread.archivedAt === null &&
    thread.settledOverride !== "settled" &&
    thread.pendingRuntimeRequest === null &&
    thread.handoff?.state !== "departing" &&
    thread.handoff?.state !== "departed" &&
    (thread.snoozedUntil == null || DateTime.toEpochMillis(thread.snoozedUntil) <= nowMs)
  );
}

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const threads = yield* ThreadManagement.ThreadManagementService;
    const settingsService = yield* ServerSettings.ServerSettingsService;
    const poolServiceOption = yield* Effect.serviceOption(ProviderPoolService.ProviderPoolService);
    if (Option.isNone(poolServiceOption)) return;
    const poolService = poolServiceOption.value;
    const history = yield* Ref.make<History>(new Map());

    const handleEvent = Effect.fn("ProviderPoolFailoverWorker.handleEvent")(function* (
      event: OrchestrationV2DomainEvent,
    ) {
      if (event.type !== "run.updated") return;
      const run = event.payload;
      if (!ThreadManagement.isTerminalRunStatus(run.status)) return;
      const failedInstanceId = run.modelSelection.instanceId;
      yield* poolService.releaseThread(run.threadId, {
        instanceId: failedInstanceId,
        messageId: run.userMessageId,
      });
      if (run.status !== "failed") return;

      const shell = yield* threads
        .getThreadShell(run.threadId)
        .pipe(Effect.orElseSucceed(() => null));
      const nowMs = yield* Clock.currentTimeMillis;
      if (!shell || !canContinue(shell, run, nowMs)) return;

      const settings = yield* settingsService.getSettings.pipe(Effect.option);
      if (Option.isNone(settings)) return;
      const poolMatch = findPoolForInstance(settings.value.providerPools, failedInstanceId);
      if (!poolMatch?.pool.autoFailover) return;

      // A retry belongs to the source run, not to whichever account is available on replay.
      const identity = `pool-failover:${run.threadId}:${run.id}`;
      const commandId = CommandId.make(identity);
      const messageId = MessageId.make(identity);
      if (yield* threads.hasReceipt(commandId)) return;
      const allowed = yield* Ref.modify(history, (current) => {
        const next = new Map<ThreadId, ReadonlyArray<Attempt>>();
        for (const [threadId, attempts] of current) {
          const recent = attempts.filter((attempt) => nowMs - attempt.atMs < FAILOVER_WINDOW_MS);
          if (recent.length) next.set(threadId, recent);
        }
        const attempts = next.get(run.threadId) ?? [];
        if (
          attempts.some((attempt) => attempt.runId === run.id) ||
          attempts.length >= Math.max(2, poolMatch.pool.memberInstanceIds.length)
        ) {
          return [false, next] as const;
        }
        next.set(run.threadId, [...attempts, { runId: run.id, atMs: nowMs }]);
        return [true, next] as const;
      });
      if (!allowed) return;

      yield* poolService.recordUsageLimit({
        instanceId: failedInstanceId,
        resetAt: shell.usageLimitResetAt,
        reason: "usage_limit",
      });

      // One automatic continuation per user turn. A second failure stays visible and retryable.
      if (run.manualContinuationOfRunId && run.userMessageId.startsWith("pool-failover:")) return;
      const resolved = yield* poolService.resolveModelSelection({
        modelSelection: run.modelSelection,
        projectId: shell.projectId,
        threadId: run.threadId,
        messageId,
        failoverPoolId: poolMatch.poolId,
        excludeInstanceIds: new Set([failedInstanceId]),
        respectSticky: false,
      });
      const target = resolved.modelSelection.instanceId;
      if (!resolved.switched || target === failedInstanceId) return;

      const release = poolService.releaseThread(run.threadId, { instanceId: target, messageId });
      // Settings, user actions and the scheduled recovery worker can race selection.
      const current = yield* threads
        .getThreadShell(run.threadId)
        .pipe(Effect.orElseSucceed(() => null));
      if (
        resolved.poolId !== poolMatch.poolId ||
        !poolMatch.pool.memberInstanceIds.includes(target) ||
        !current ||
        current.projectId !== shell.projectId ||
        !canContinue(current, run, yield* Clock.currentTimeMillis)
      )
        return yield* release;

      yield* threads
        .dispatch({
          type: "message.dispatch",
          commandId,
          messageId,
          threadId: run.threadId,
          modelSelection: resolved.modelSelection,
          manualContinuationOfRunId: run.id,
          text: "",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "agent",
          creationSource: "server",
        })
        .pipe(
          Effect.tap(() =>
            Effect.logInfo("account-pool.failover.dispatched", {
              threadId: run.threadId,
              poolId: poolMatch.poolId,
              fromInstanceId: failedInstanceId,
              toInstanceId: target,
            }),
          ),
          Effect.catchCause((cause) =>
            release.pipe(
              Effect.andThen(
                Effect.logWarning("account-pool.failover.dispatch-failed", {
                  threadId: run.threadId,
                  poolId: poolMatch.poolId,
                  cause,
                }),
              ),
            ),
          ),
        );
    });

    yield* forkParked(
      Stream.runForEach(orchestrator.streamDomainEvents, (event) =>
        handleEvent(event).pipe(Effect.ignoreCause({ log: true })),
      ),
    );
  }),
);
