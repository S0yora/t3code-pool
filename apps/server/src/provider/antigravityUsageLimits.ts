import type {
  AntigravitySettings,
  ServerProviderUsageLimits,
  ServerProviderUsageWindow,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { compareSemverVersions } from "@t3tools/shared/semver";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import { GEMINI_API_USAGE_URL } from "@t3tools/shared/usageLimits";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { collectUint8StreamText } from "@t3tools/provider-core/server/collectStreamText";
import {
  makeUnavailableUsageLimits,
  makeUsageLimits,
} from "@t3tools/provider-core/server/usageLimits";

import {
  antigravityProfileSettings,
  antigravityUsageEnvironment,
  resolveAntigravityCaBundle,
} from "./antigravityAuthSupport.ts";
import type { AntigravityInstallationError } from "./AntigravityInstallation.ts";

/** The first release with `agy usage`. */
const ANTIGRAVITY_USAGE_MIN_VERSION = "1.5.22";

const UPDATE_MESSAGE = `Update Antigravity to ${ANTIGRAVITY_USAGE_MIN_VERSION} or newer to see limits.`;
const SIGN_IN_MESSAGE = "Sign in with Google to see Antigravity limits.";
const FAILED_MESSAGE = "Could not read Antigravity limits. Refresh limits to retry.";

// Validate groups and buckets independently: one malformed or disabled sibling must
// not hide the rest of the account's quotas.
const decodeGroup = Schema.decodeUnknownOption(
  Schema.Struct({
    name: Schema.optional(Schema.NullOr(Schema.String)),
    buckets: Schema.optional(Schema.NullOr(Schema.Array(Schema.Unknown))),
  }),
);
const decodeBucket = Schema.decodeUnknownOption(
  Schema.Struct({
    id: Schema.String,
    name: Schema.optional(Schema.NullOr(Schema.String)),
    window: Schema.optional(Schema.NullOr(Schema.String)),
    remaining_fraction: Schema.optional(Schema.NullOr(Schema.Number)),
    remaining_amount: Schema.optional(
      Schema.NullOr(Schema.Union([Schema.Number, Schema.NumberFromString])),
    ),
    reset_time: Schema.optional(Schema.NullOr(Schema.String)),
    disabled: Schema.optional(Schema.Boolean),
  }),
);
const decodeUsageOutput = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      status: Schema.Literal("SUCCESS"),
      command: Schema.Struct({
        name: Schema.Literal("usage"),
        data: Schema.Struct({ groups: Schema.Array(Schema.Unknown) }),
      }),
    }),
  ),
);

const WINDOWS = {
  "5h": { kind: "session", label: "5-hour", mins: 5 * 60 },
  weekly: { kind: "weekly", label: "Weekly", mins: 7 * 24 * 60 },
} as const;

// Never forward arbitrary provider output (paths, credentials and project identifiers)
// to all connected clients or logs, even if a line starts with "Error:".
function unavailableOutput(output: string, checkedAt: string): ServerProviderUsageLimits {
  if (/please sign in|not signed in|login required/i.test(output)) {
    return makeUnavailableUsageLimits({
      checkedAt,
      reason: "unsupported",
      message: SIGN_IN_MESSAGE,
    });
  }
  if (/(?:unexpected argument|unknown command|invalid choice)[: ]+["']?usage\b/i.test(output)) {
    return makeUnavailableUsageLimits({
      checkedAt,
      reason: "unsupported",
      message: UPDATE_MESSAGE,
    });
  }
  let message = FAILED_MESSAGE;
  if (/eligibility check failed|not eligible/i.test(output)) {
    message =
      "Eligibility check failed. Check Antigravity availability for this account and location.";
  } else if (
    /network (?:is )?unreachable|connection refused|temporarily unavailable|timed? out/i.test(
      output,
    )
  ) {
    message = "Antigravity is unreachable. Check the connection and refresh limits.";
  }
  return makeUnavailableUsageLimits({ checkedAt, reason: "probeFailed", message });
}

/** Maps `agy usage --json` output; groups such as Gemini and Claude/GPT are metered apart. */
function antigravityUsageOutputToLimits(
  stdout: string,
  checkedAt: string,
  version: string | null,
): ServerProviderUsageLimits {
  const decoded = decodeUsageOutput(stdout.trim());
  if (Option.isNone(decoded)) return unavailableOutput(stdout, checkedAt);
  const windows: ServerProviderUsageWindow[] = [];
  const counts: Array<NonNullable<ServerProviderUsageLimits["counts"]>[number]> = [];
  const seen = new Set<string>();
  let informationalOnly = false;
  let ambiguousZero = false;
  for (const rawGroup of decoded.value.command.data.groups) {
    const group = decodeGroup(rawGroup);
    if (Option.isNone(group)) continue;
    const { name, buckets } = group.value;
    if (!buckets?.length && name?.trim()) informationalOnly = true;
    for (const rawBucket of buckets ?? []) {
      const decodedBucket = decodeBucket(rawBucket);
      if (Option.isNone(decodedBucket)) continue;
      const bucket = decodedBucket.value;
      const id = bucket.id.trim();
      if (!id || seen.has(id) || bucket.disabled) continue;
      const window =
        bucket.window === "5h" || bucket.window === "weekly" ? WINDOWS[bucket.window] : undefined;
      const reset = DateTime.make(bucket.reset_time ?? "");
      // An untouched bucket reports the Unix epoch: its window has not started.
      const resetsAt =
        Option.isSome(reset) && DateTime.toEpochMillis(reset.value) > 0
          ? DateTime.formatIso(reset.value)
          : undefined;
      const common = {
        id,
        label: `${name?.trim() || "Antigravity"} · ${window?.label ?? (bucket.name?.trim() || "Quota")}`,
        ...(resetsAt ? { resetsAt } : {}),
      };
      const fraction = bucket.remaining_fraction;
      const amount = bucket.remaining_amount;
      if (fraction != null && fraction >= 0 && fraction <= 1) {
        windows.push({
          ...common,
          kind: window?.kind ?? "other",
          usedPercent: (1 - fraction) * 100,
          ...(window ? { windowDurationMins: window.mins } : {}),
        });
      } else if (amount != null && Number.isSafeInteger(amount) && amount >= 0) {
        // Before v1.5.28, agy also emitted a zero count when the amount was unknown.
        if (amount === 0 && version !== null && compareSemverVersions(version, "1.5.28") < 0) {
          ambiguousZero = true;
          continue;
        }
        counts.push({ ...common, remaining: amount });
      } else {
        continue;
      }
      seen.add(id);
    }
  }
  if (windows.length || counts.length) {
    return { ...makeUsageLimits({ checkedAt, windows }), ...(counts.length ? { counts } : {}) };
  }
  if (ambiguousZero || informationalOnly) {
    return makeUnavailableUsageLimits({
      checkedAt,
      reason: "unsupported",
      message: ambiguousZero
        ? "Update Antigravity to 1.5.28 or newer for accurate remaining counts."
        : "This Antigravity plan does not report individual quotas.",
    });
  }
  return makeUnavailableUsageLimits({
    checkedAt,
    reason: "probeFailed",
    message: "Antigravity did not return quota data. Refresh limits to retry.",
  });
}

export const makeAntigravityUsageProbe = Effect.fn("makeAntigravityUsageProbe")(function* (input: {
  readonly profileDirectory: string;
  readonly authMethod: AntigravitySettings["authMethod"];
  readonly gcpProject: string;
  readonly gcpLocation: string;
  readonly environment: NodeJS.ProcessEnv;
  /** The executable sessions use, held for the duration of the read. */
  readonly executable: Effect.Effect<
    { readonly executablePath: string; readonly version: string | null },
    AntigravityInstallationError,
    Scope.Scope
  >;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const caBundlePath = yield* resolveAntigravityCaBundle(
    yield* HostProcess.Platform,
    input.environment,
  );
  const tokenPath = path.join(input.profileDirectory, "antigravity-acp", "antigravity-oauth-token");
  const usageHome = path.join(input.profileDirectory, "usage-home");
  const usageTokenPath = path.join(
    usageHome,
    ".gemini",
    "antigravity-cli",
    "antigravity-oauth-token",
  );

  const clear = fs.remove(usageTokenPath, { force: true }).pipe(Effect.ignore);
  const read = Effect.gen(function* () {
    const checkedAt = DateTime.formatIso(yield* DateTime.now);
    // Project-based limits are not subscription quotas and never need a copied OAuth token.
    if (input.authMethod === "gemini-api-key") {
      return {
        ...makeUnavailableUsageLimits({
          checkedAt,
          reason: "unsupported",
          message:
            "Gemini API limits apply to the project, not the key. Check them in Google AI Studio.",
        }),
        externalUsage: {
          label: "Google AI Studio",
          url: GEMINI_API_USAGE_URL,
        },
      };
    }
    if (input.authMethod === "agent-platform") {
      return makeUnavailableUsageLimits({
        checkedAt,
        reason: "unsupported",
        message: "Agent Platform uses project quotas. Check them in Google Cloud.",
      });
    }
    if (!(yield* fs.exists(tokenPath))) {
      return makeUnavailableUsageLimits({
        checkedAt,
        reason: "unsupported",
        message: SIGN_IN_MESSAGE,
      });
    }
    const executable = yield* input.executable;
    if (
      executable.version !== null &&
      compareSemverVersions(executable.version, ANTIGRAVITY_USAGE_MIN_VERSION) < 0
    ) {
      return makeUnavailableUsageLimits({
        checkedAt,
        reason: "unsupported",
        message: UPDATE_MESSAGE,
      });
    }
    // Copy each time so the read follows the instance's current sign-in, not an older account.
    yield* fs.makeDirectory(path.dirname(usageTokenPath), { recursive: true, mode: 0o700 });
    // Match the ACP account without importing the user's CLI config or API keys.
    yield* fs.writeFileString(
      path.join(path.dirname(usageTokenPath), "settings.json"),
      antigravityProfileSettings({
        authMethod: input.authMethod,
        gcpProject: input.authMethod === "oauth-business" ? input.gcpProject : "",
        gcpLocation: input.authMethod === "oauth-business" ? input.gcpLocation : "",
      }),
      { mode: 0o600 },
    );
    yield* fs.copyFile(tokenPath, usageTokenPath);
    yield* fs.chmod(usageTokenPath, 0o600);
    const env = antigravityUsageEnvironment(input.environment, usageHome, caBundlePath);
    const resolved = yield* resolveSpawnCommand(executable.executablePath, ["usage", "--json"], {
      env,
    });
    const child = yield* spawner.spawn(
      ChildProcess.make(resolved.command, resolved.args, {
        cwd: usageHome,
        env,
        extendEnv: false,
        shell: resolved.shell,
        stdin: "ignore",
      }),
    );
    const [stdout, stderr, exitCode] = yield* Effect.all(
      [
        collectUint8StreamText({ stream: child.stdout, maxBytes: 256 * 1024 }),
        collectUint8StreamText({ stream: child.stderr, maxBytes: 16 * 1024 }),
        child.exitCode,
      ],
      { concurrency: "unbounded" },
    );
    if (Number(exitCode) === 0) {
      return antigravityUsageOutputToLimits(stdout.text, checkedAt, executable.version);
    }
    return unavailableOutput(`${stderr.text}\n${stdout.text}`, checkedAt);
  });

  return {
    probe: read.pipe(
      Effect.scoped,
      Effect.timeout("30 seconds"),
      // The private usage home can be reused, but the copy of the sign-in never outlives a read.
      Effect.ensuring(clear),
      Effect.catch(() =>
        Effect.map(DateTime.now, (now) =>
          makeUnavailableUsageLimits({
            checkedAt: DateTime.formatIso(now),
            reason: "probeFailed",
            message: FAILED_MESSAGE,
          }),
        ),
      ),
    ),
    clear,
  };
});
