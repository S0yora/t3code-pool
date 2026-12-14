import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { ServerProviderUsageLimits } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as HostProcess from "@t3tools/shared/HostProcess";

import { makeAntigravityUsageProbe } from "./antigravityUsageLimits.ts";

const decodeLimits = Schema.decodeEffect(ServerProviderUsageLimits);

// Recorded from `agy usage --json` 1.5.22 (descriptions trimmed).
const USAGE_OUTPUT = {
  conversation_id: "",
  status: "SUCCESS",
  response: "",
  command: {
    name: "usage",
    data: {
      groups: [
        {
          name: "Gemini Models",
          buckets: [
            {
              id: "gemini-weekly",
              name: "Weekly Limit Remaining",
              window: "weekly",
              remaining_fraction: 0.4327886402606964,
              reset_time: "2026-12-08T06:54:52Z",
            },
            {
              id: "gemini-5h",
              name: "Five Hour Limit Remaining",
              window: "5h",
              remaining_fraction: 0,
              reset_time: "2026-12-02T20:37:12Z",
            },
          ],
        },
        {
          name: "Claude and GPT models",
          buckets: [
            {
              id: "3p-5h",
              name: "Five Hour Limit Remaining",
              window: "5h",
              remaining_fraction: 1,
              reset_time: "1970-01-01T00:00:00Z",
            },
          ],
        },
      ],
    },
  },
};

const shellQuote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

const probeWith = Effect.fn("probeWith")(function* (input: {
  readonly script: string;
  readonly version?: string | null;
  readonly signedIn?: boolean;
  readonly enterprise?: boolean;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-usage-" });
  const profileDirectory = path.join(root, "profile");
  if (input.signedIn !== false) {
    yield* fs.makeDirectory(path.join(profileDirectory, "antigravity-acp"), { recursive: true });
    yield* fs.writeFileString(
      path.join(profileDirectory, "antigravity-acp", "antigravity-oauth-token"),
      "instance-token",
    );
  }
  const executablePath = path.join(root, "agy");
  yield* fs.writeFileString(executablePath, `#!/bin/sh\n${input.script}\n`);
  yield* fs.chmod(executablePath, 0o755);
  const usage = yield* makeAntigravityUsageProbe({
    profileDirectory,
    authMethod: input.enterprise ? "oauth-business" : "oauth-personal",
    gcpProject: input.enterprise ? "test-project" : "",
    gcpLocation: input.enterprise ? "test-location" : "",
    environment: {
      PATH: "/usr/bin:/bin",
      AGY_ADC_AUTH: "true",
      GEMINI_API_KEY: "not-the-oauth-identity",
      GOOGLE_CLOUD_PROJECT: "wrong-project",
    },
    executable: Effect.succeed({
      executablePath,
      version: input.version === undefined ? "1.5.22" : input.version,
    }),
  });
  const result = yield* usage.probe;
  const copied = path.join(
    profileDirectory,
    "usage-home",
    ".gemini",
    "antigravity-cli",
    "antigravity-oauth-token",
  );
  expect(yield* fs.exists(copied)).toBe(false);
  return result;
});

// The fake agy is a POSIX shell script.
describe("Antigravity usage limits", () => {
  it.layer(NodeServices.layer)((it) => {
    it.effect("reads `agy usage --json` with the instance's sign-in", () =>
      Effect.gen(function* () {
        if (yield* HostProcess.isWindows) return;
        const limits = yield* probeWith({
          script: [
            `[ "$1 $2" = "usage --json" ] || exit 9`,
            `[ "$(cat "$HOME/.gemini/antigravity-cli/antigravity-oauth-token")" = instance-token ] || exit 8`,
            `printf '%s' ${shellQuote(JSON.stringify(USAGE_OUTPUT))}`,
          ].join("\n"),
        });
        expect(limits.unavailable).toBeUndefined();
        expect(limits.windows).toEqual([
          {
            id: "3p-5h",
            kind: "session",
            label: "Claude and GPT models · 5-hour",
            usedPercent: 0,
            windowDurationMins: 300,
          },
          {
            id: "gemini-5h",
            kind: "session",
            label: "Gemini Models · 5-hour",
            usedPercent: 100,
            resetsAt: "2026-12-02T20:37:12.000Z",
            windowDurationMins: 300,
          },
          {
            id: "gemini-weekly",
            kind: "weekly",
            label: "Gemini Models · Weekly",
            usedPercent: expect.closeTo(56.72, 2),
            resetsAt: "2026-12-08T06:54:52.000Z",
            windowDurationMins: 10080,
          },
        ]);
      }).pipe(Effect.scoped),
    );

    it.effect("keeps valid Gemini quotas and counts when sibling buckets are unusable", () =>
      Effect.gen(function* () {
        if (yield* HostProcess.isWindows) return;
        const output = {
          status: "SUCCESS",
          command: {
            name: "usage",
            data: {
              groups: [
                null,
                {
                  name: "Gemini",
                  buckets: [
                    {
                      id: "gemini-5h",
                      window: "5h",
                      remaining_fraction: 0.75,
                      remaining_amount: 80,
                    },
                    {
                      id: "gemini-weekly",
                      window: "weekly",
                      remaining_fraction: null,
                      remaining_amount: 0,
                    },
                    { id: "empty", remaining_fraction: null },
                    { id: "invalid", remaining_fraction: 1.5 },
                    { id: "disabled", remaining_fraction: 0, disabled: true },
                    { id: "gemini-5h", remaining_fraction: 0.2 },
                    { id: "  ", remaining_fraction: 0 },
                  ],
                },
                {
                  name: "Claude and GPT",
                  buckets: [
                    {
                      id: "3p-weekly",
                      window: "weekly",
                      remaining_amount: 12,
                      reset_time: "2026-12-19T12:00:00Z",
                    },
                    { id: "3p-5h", window: "5h", remaining_fraction: "unavailable" },
                  ],
                },
              ],
            },
          },
        };
        const limits = yield* probeWith({
          version: "1.5.30",
          enterprise: true,
          script: [
            '[ -z "$AGY_ADC_AUTH$GEMINI_API_KEY$GOOGLE_CLOUD_PROJECT" ] || exit 7',
            'settings="$HOME/.gemini/antigravity-cli/settings.json"',
            "grep -q 'oauth-business' \"$settings\" && grep -q 'test-project' \"$settings\" && grep -q 'test-location' \"$settings\" || exit 8",
            `printf '%s' ${shellQuote(JSON.stringify(output))}`,
          ].join("\n"),
        });
        expect(limits.windows).toEqual([
          {
            id: "gemini-5h",
            kind: "session",
            label: "Gemini · 5-hour",
            usedPercent: 25,
            windowDurationMins: 300,
          },
        ]);
        expect(limits.counts).toEqual([
          { id: "gemini-weekly", label: "Gemini · Weekly", remaining: 0 },
          {
            id: "3p-weekly",
            label: "Claude and GPT · Weekly",
            remaining: 12,
            resetsAt: "2026-12-19T12:00:00.000Z",
          },
        ]);
        expect(yield* decodeLimits(limits)).toEqual(limits);
      }).pipe(Effect.scoped),
    );

    it.effect.each([
      {
        name: "a plan without metered buckets",
        version: "1.5.30",
        script: `echo '{"status":"SUCCESS","command":{"name":"usage","data":{"groups":[{"name":"Shared","buckets":[]}]}}}'`,
        expected: { reason: "unsupported", message: expect.stringContaining("plan") },
      },
      {
        name: "the ambiguous zero count reported by older CLIs",
        version: "1.5.27",
        script: `echo '{"status":"SUCCESS","command":{"name":"usage","data":{"groups":[{"buckets":[{"id":"gemini-5h","remaining_amount":0}]}]}}}'`,
        expected: { reason: "unsupported", message: expect.stringContaining("1.5.28") },
      },
      {
        name: "an unknown CLI error without revealing provider output",
        script: "echo 'Error: private-response=secret-path' >&2; exit 1",
        expected: { reason: "probeFailed", message: expect.not.stringContaining("secret-path") },
      },
      {
        name: "a runtime older than 1.5.22",
        version: "1.5.21",
        script: "exit 9",
        expected: { reason: "unsupported", message: expect.stringContaining("1.5.22") },
      },
      {
        name: "an unversioned runtime without the subcommand",
        version: null,
        script: `echo 'Error: unexpected argument "usage".' >&2; exit 1`,
        expected: { reason: "unsupported", message: expect.stringContaining("1.5.22") },
      },
      {
        name: "a signed-out CLI",
        script: "echo 'Error: Please sign in to view account usage.' >&2; exit 1",
        expected: { reason: "unsupported", message: expect.stringContaining("Sign in") },
      },
      {
        name: "a failed read",
        script: "echo 'Error: network unreachable' >&2; exit 1",
        expected: { reason: "probeFailed", message: expect.stringContaining("unreachable") },
      },
      {
        name: "an ineligible location or account",
        script:
          "echo 'Error: Eligibility check failed: Your current account is not eligible for Antigravity, because it is not currently available in your location.' >&2; exit 1",
        expected: {
          reason: "probeFailed",
          message: expect.stringContaining("Eligibility check failed"),
        },
      },
      {
        name: "an unexpected payload",
        script: `echo '{"status":"SUCCESS","command":{"name":"usage","data":{}}}'`,
        expected: { reason: "probeFailed" },
      },
    ])("reports $name as unavailable", ({ script, version, expected }) =>
      Effect.gen(function* () {
        if (yield* HostProcess.isWindows) return;
        const limits = yield* probeWith({ script, ...(version === undefined ? {} : { version }) });
        expect(limits.windows).toEqual([]);
        expect(limits.unavailable).toMatchObject(expected);
      }).pipe(Effect.scoped),
    );
  });
});
