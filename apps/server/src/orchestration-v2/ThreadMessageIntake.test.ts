import * as DocumentText from "../provider/DocumentText.ts";
import * as ProviderPoolService from "../provider/ProviderPoolService.ts";
import * as ThreadLaunch from "./ThreadLaunchService.ts";
// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  ChatAttachmentId,
  CommandId,
  GuestMessageId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderPoolId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  type OrchestrationV2Command,
  type OrchestrationV2ServerCommand,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import {
  createAttachmentId,
  createPendingAttachmentId,
  resolveAttachmentPath,
} from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import { OrchestratorDispatchError } from "./Orchestrator.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";
import * as ThreadMessageIntake from "./ThreadMessageIntake.ts";

const dispatchCommand = (command: OrchestrationV2Command, sender = { managesProviders: true }) =>
  ThreadMessageIntake.dispatchCommand(command, sender);

const layerIntakeTest = ServerConfig.layerTest(process.cwd(), {
  prefix: "t3-question-intake-",
}).pipe(
  Layer.provideMerge(DocumentText.layer.pipe(Layer.provideMerge(NodeServices.layer))),
  Layer.provideMerge(ServerSettings.layerTest()),
);

const layerFailingDispatchHandler =
  (captured: OrchestrationV2ServerCommand[]) => (command: OrchestrationV2ServerCommand) => {
    captured.push(command);
    return Effect.fail(
      new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "Stop after intake",
      }),
    );
  };

const noPendingRuntimeRequests: ThreadManagementService.ThreadManagementServiceShape["getThreadRecords"] =
  () =>
    Effect.succeed({ runtimeRequests: [] } as unknown as Effect.Success<
      ReturnType<ThreadManagementService.ThreadManagementServiceShape["getThreadRecords"]>
    >);

const layerFailingDispatch = (captured: OrchestrationV2ServerCommand[]) =>
  Layer.mock(ThreadManagementService.ThreadManagementService)({
    dispatch: layerFailingDispatchHandler(captured),
    getThreadRecords: noPendingRuntimeRequests,
  });

it.effect("claims question uploads and passes readable paths through the V2 request command", () =>
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const id = ChatAttachmentId.make(createPendingAttachmentId()!);
    NodeFS.writeFileSync(
      NodePath.join(config.attachmentsDir, `${id}.png`),
      new Uint8Array([1, 2, 3]),
    );
    const captured: OrchestrationV2ServerCommand[] = [];
    yield* dispatchCommand({
      type: "runtime-request.respond",
      commandId: CommandId.make("answer-1"),
      threadId: ThreadId.make("thread-answer"),
      requestId: RuntimeRequestId.make("request-1"),
      answers: { q: ["Selected option"] },
      attachmentsByQuestionId: {
        q: [{ type: "image", id, name: "screen.png", mimeType: "image/png", sizeBytes: 3 }],
      },
    }).pipe(Effect.provide(layerFailingDispatch(captured)), Effect.result);
    expect(captured).toHaveLength(1);
    const command = captured[0]!;
    expect(command.type).toBe("runtime-request.respond");
    if (command.type !== "runtime-request.respond") return;
    const attachment = command.attachmentsByQuestionId?.q?.[0];
    expect(attachment).toBeDefined();
    const path = resolveAttachmentPath({
      attachmentsDir: config.attachmentsDir,
      attachment: attachment!,
    });
    expect(path).not.toBeNull();
    expect(NodeFS.readFileSync(path!)).toEqual(Buffer.from([1, 2, 3]));
    expect(command.answers?.q).toEqual([
      "Selected option",
      `Attached image "screen.png": ${JSON.stringify(path)}`,
    ]);
  }).pipe(Effect.provide(layerIntakeTest)),
);

it.effect("retains claimed copies when dispatch failure may have been accepted", () =>
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const pendingId = ChatAttachmentId.make(createPendingAttachmentId()!);
    NodeFS.writeFileSync(
      NodePath.join(config.attachmentsDir, `${pendingId}.png`),
      new Uint8Array([1, 2, 3]),
    );
    const captured: OrchestrationV2ServerCommand[] = [];
    const result = yield* dispatchCommand({
      type: "runtime-request.respond",
      commandId: CommandId.make("answer-ambiguous"),
      threadId: ThreadId.make("thread-ambiguous"),
      requestId: RuntimeRequestId.make("request-ambiguous"),
      answers: { q: ["one"] },
      attachmentsByQuestionId: {
        q: [
          {
            type: "image",
            id: pendingId,
            name: "screen.png",
            mimeType: "image/png",
            sizeBytes: 3,
          },
        ],
      },
    }).pipe(Effect.provide(layerFailingDispatch(captured)), Effect.result);
    expect(result._tag).toBe("Failure");
    expect(captured).toHaveLength(1);
    const threadFiles = NodeFS.readdirSync(config.attachmentsDir).filter((entry) =>
      entry.startsWith("thread-ambiguous-"),
    );
    expect(threadFiles).toHaveLength(1);
    expect(NodeFS.existsSync(NodePath.join(config.attachmentsDir, `${pendingId}.png`))).toBe(true);
  }).pipe(Effect.provide(layerIntakeTest)),
);

it.effect("sends a guest message with the guest's files, never ones the client names", () =>
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const guestFile = {
      type: "image" as const,
      id: ChatAttachmentId.make(createAttachmentId("thread-guest")!),
      name: "screen.png",
      mimeType: "image/png",
      sizeBytes: 3,
    };
    NodeFS.writeFileSync(
      NodePath.join(config.attachmentsDir, `${guestFile.id}.png`),
      new Uint8Array([1, 2, 3]),
    );
    const guestMessageId = GuestMessageId.make("guest-message:files");
    const captured: OrchestrationV2ServerCommand[] = [];
    const layerGuestShare = Layer.mock(ThreadManagementService.ThreadManagementService)({
      dispatch: layerFailingDispatchHandler(captured),
      // Only the share is read.
      getThreadSnapshotWindow: () =>
        Effect.succeed({
          projection: {
            thread: {
              guestShare: {
                messages: [{ id: guestMessageId, status: "pending", attachments: [guestFile] }],
              },
            },
          },
        } as unknown as Effect.Success<
          ReturnType<
            ThreadManagementService.ThreadManagementServiceShape["getThreadSnapshotWindow"]
          >
        >),
    });
    yield* dispatchCommand({
      type: "message.dispatch",
      commandId: CommandId.make("send-guest-message"),
      threadId: ThreadId.make("thread-guest"),
      messageId: MessageId.make("message-guest"),
      guestMessageId,
      text: "",
      attachments: [{ ...guestFile, id: ChatAttachmentId.make("thread-guest-owner-file") }],
      dispatchMode: { type: "queue_after_active" },
      createdBy: "user",
      creationSource: "web",
    }).pipe(Effect.provide(layerGuestShare), Effect.result);
    const command = captured[0];
    if (command?.type !== "message.dispatch") throw new Error("Expected a message dispatch.");
    expect(command.attachments).toHaveLength(1);
    // The guest's file, which is already the thread's.
    expect(command.attachments).toEqual([guestFile]);
  }).pipe(Effect.provide(layerIntakeTest)),
);

it.effect("a queued /logout edit without provider management must keep an attachment", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("thread-sign-out-edit");
    const image = {
      type: "image" as const,
      id: ChatAttachmentId.make(createAttachmentId(threadId)!),
      name: "shot.png",
      mimeType: "image/png",
      sizeBytes: 3,
    };
    const config = yield* ServerConfig.ServerConfig;
    NodeFS.writeFileSync(
      NodePath.join(config.attachmentsDir, `${image.id}.png`),
      new Uint8Array([1, 2, 3]),
    );
    const captured: OrchestrationV2ServerCommand[] = [];
    // The edit omits `attachments`, as an older client's does, so the queued ones stay.
    const edit = (run: string, managesProviders: boolean) =>
      dispatchCommand(
        {
          type: "queued-run.edit",
          commandId: CommandId.make(`edit-${run}-${managesProviders}`),
          threadId,
          runId: RunId.make(run),
          text: " /LOGOUT ",
        },
        { managesProviders },
      ).pipe(
        Effect.provide(
          Layer.mock(ThreadManagementService.ThreadManagementService)({
            dispatch: layerFailingDispatchHandler(captured),
            hasReceipt: (commandId) => Effect.succeed(commandId === "edit-replayed-false"),
            getThreadRecords: () =>
              Effect.succeed({
                runs: ["attached", "bare"].map((id) => ({
                  id: RunId.make(id),
                  status: "queued",
                  userMessageId: MessageId.make(id),
                })),
              } as never),
            getMessagesById: (_threadId, [id]) =>
              Effect.succeed(
                new Map([[id, { attachments: id === "attached" ? [image] : [] }]]) as never,
              ),
          }),
        ),
        Effect.flip,
      );

    expect((yield* edit("bare", false))._tag).toBe("EnvironmentAuthorizationError");
    expect((yield* edit("started", false))._tag).toBe("EnvironmentAuthorizationError");
    expect(captured).toEqual([]);
    yield* edit("attached", false);
    yield* edit("bare", true);
    // A retry of an accepted edit reaches its receipt after its run left the queue.
    yield* edit("replayed", false);
    // The kept files are pinned, so an edit racing this one cannot strip them afterwards.
    expect(captured).toMatchObject([
      { runId: "attached", attachments: [image] },
      { runId: "bare" },
      { runId: "replayed" },
    ]);
    expect(captured[1]).not.toHaveProperty("attachments");
    expect(captured[2]).not.toHaveProperty("attachments");
  }).pipe(Effect.provide(layerIntakeTest)),
);

const accountA = ProviderInstanceId.make("a");
const accountB = ProviderInstanceId.make("b");
const poolProject = ProjectId.make("test");
const poolThread = ThreadId.make("pool-thread");
const originalModel = { instanceId: accountA, model: "synthetic" };
const mockPool = (
  reservations: ProviderPoolService.ResolvePoolSelectionInput[],
  releases: string[],
) =>
  Layer.mock(ProviderPoolService.ProviderPoolService)({
    resolveModelSelection: (input) =>
      Effect.sync(() => {
        reservations.push(input);
        return {
          modelSelection: { ...input.modelSelection, instanceId: accountB },
          poolId: ProviderPoolId.make("pool"),
          switched: true,
        };
      }),
    releaseThread: (_, lease) =>
      Effect.sync(() => {
        if (lease?.messageId) releases.push(lease.messageId);
      }),
  });

it.effect(
  "only reserves for a new idle message, not account commands, live steering or receipts",
  () =>
    Effect.gen(function* () {
      const reservations: ProviderPoolService.ResolvePoolSelectionInput[] = [];
      const releases: string[] = [];
      const sent: OrchestrationV2ServerCommand[] = [];
      let active = false;
      const threads = Layer.mock(ThreadManagementService.ThreadManagementService)({
        getThreadShell: () =>
          Effect.succeed({
            id: poolThread,
            projectId: poolProject,
            latestRunId: RunId.make("latest"),
            activeRunId: active ? RunId.make("latest") : null,
            modelSelection: originalModel,
          } as never),
        hasReceipt: (commandId) => Effect.succeed(commandId === "replay"),
        dispatch: (command) =>
          Effect.gen(function* () {
            sent.push(command);
            return yield* new ThreadManagementService.ThreadManagementProviderInstanceDisabledError(
              {
                projectId: poolProject,
                instanceId: accountB,
              },
            );
          }),
      });
      const send = (id: string, text: string, steer = false) =>
        dispatchCommand({
          type: "message.dispatch",
          commandId: CommandId.make(id),
          messageId: MessageId.make(id),
          threadId: poolThread,
          modelSelection: originalModel,
          text,
          attachments: [],
          dispatchMode: steer
            ? { type: "steer_active", targetRunId: RunId.make("latest") }
            : { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        }).pipe(Effect.result);
      yield* Effect.gen(function* () {
        yield* send("logout", " /LOGOUT ");
        yield* send("compact", "/compact");
        yield* send("steer", "go", true);
        yield* send("replay", "go");
        active = true;
        yield* send("busy", "go");
        active = false;
        yield* send("new", "go");
      }).pipe(Effect.provide(Layer.merge(threads, mockPool(reservations, releases))));
      expect(
        sent.map(
          (command) => command.type === "message.dispatch" && command.modelSelection?.instanceId,
        ),
      ).toEqual([accountA, accountA, accountA, accountA, accountA, accountB]);
      expect(reservations).toHaveLength(1);
      expect(reservations[0]).toMatchObject({
        threadId: poolThread,
        projectId: poolProject,
        messageId: "new",
        preferredInstanceId: accountA,
      });
      expect(releases).toEqual(["new"]);
    }).pipe(Effect.provide(layerIntakeTest)),
);

it.effect(
  "never takes a lease for drafts, imports or maintenance; releases rejected launches",
  () =>
    Effect.gen(function* () {
      const reservations: ProviderPoolService.ResolvePoolSelectionInput[] = [];
      const releases: string[] = [];
      const captured: ProviderInstanceId[] = [];
      const launches = Layer.mock(ThreadLaunch.ThreadLaunchService)({
        launch: (input) =>
          Effect.gen(function* () {
            captured.push(input.modelSelection.instanceId);
            return yield* new ThreadManagementService.ThreadManagementProviderInstanceDisabledError(
              {
                projectId: poolProject,
                instanceId: input.modelSelection.instanceId,
              },
            );
          }),
      });
      const launch = (overrides: Partial<ThreadLaunch.ThreadLaunchInput>) =>
        ThreadMessageIntake.launchThread({
          title: "Test",
          projectId: poolProject,
          threadId: poolThread,
          commandId: CommandId.make("launch"),
          runtimeMode: "full-access",
          interactionMode: "default",
          workspaceStrategy: { type: "root" },
          createdBy: "user",
          creationSource: "web",
          modelSelection: originalModel,
          ...overrides,
        }).pipe(Effect.result);
      const initialMessage = { messageId: MessageId.make("first"), text: "go", attachments: [] };
      yield* Effect.gen(function* () {
        yield* launch({});
        yield* launch({ initialMessage: { ...initialMessage, text: "/logout" } });
        yield* launch({ initialMessage, reuseExistingThread: true });
        yield* launch({
          initialMessage,
          importedNativeThread: {
            ref: {
              driver: ProviderDriverKind.make("codex"),
              nativeId: "local",
              strength: "strong",
            },
          },
        });
        yield* launch({ initialMessage });
      }).pipe(Effect.provide(Layer.merge(launches, mockPool(reservations, releases))));
      expect(captured).toEqual([accountA, accountA, accountA, accountA, accountB]);
      expect(reservations).toHaveLength(1);
      expect(releases).toEqual(["first"]);
    }).pipe(Effect.provide(layerIntakeTest)),
);

it.effect("uses the same pool on CLI sends while keeping steering on the active account", () =>
  Effect.gen(function* () {
    const reservations: ProviderPoolService.ResolvePoolSelectionInput[] = [];
    const releases: string[] = [];
    const selections: Array<ProviderInstanceId | undefined> = [];
    const threads = Layer.mock(ThreadManagementService.ThreadManagementService)({
      getThreadShell: () =>
        Effect.succeed({
          id: poolThread,
          projectId: poolProject,
          latestRunId: RunId.make("latest"),
          activeRunId: null,
          modelSelection: originalModel,
        } as never),
      hasReceipt: () => Effect.succeed(false),
      sendToThread: (input) =>
        Effect.gen(function* () {
          selections.push(input.modelSelection?.instanceId);
          return yield* new ThreadManagementService.ThreadManagementProviderInstanceDisabledError({
            projectId: poolProject,
            instanceId: accountB,
          });
        }),
    });
    yield* Effect.gen(function* () {
      for (const mode of ["steer", "restart", "auto"] as const) {
        yield* ThreadMessageIntake.sendToThread({
          commandId: CommandId.make(mode),
          messageId: MessageId.make(mode),
          threadId: poolThread,
          projectId: poolProject,
          text: "go",
          attachments: [],
          createdBy: "user",
          creationSource: "server",
          modelSelection: originalModel,
          mode,
        }).pipe(Effect.result);
      }
    }).pipe(Effect.provide(Layer.merge(threads, mockPool(reservations, releases))));
    expect(selections).toEqual([accountA, accountA, accountB]);
    expect(releases).toEqual(["auto"]);
    expect(reservations).toHaveLength(1);
  }).pipe(Effect.provide(layerIntakeTest)),
);
