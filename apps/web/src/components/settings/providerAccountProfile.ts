export type ProviderProfileMode = "default" | "shared" | "private";

export interface ProviderAccountProfile {
  readonly driver: "codex" | "claudeAgent";
  readonly mode: ProviderProfileMode;
  readonly slot: string;
}

type ProfilePaths = Partial<Record<"homePath" | "shadowHomePath", string>>;

export function profilePaths(
  profile: ProviderAccountProfile | undefined,
  mode: ProviderProfileMode,
  managed = false,
): ProfilePaths {
  if (!profile || mode === "default") return {};
  const { driver, slot } = profile;
  if (driver === "claudeAgent") return { homePath: `~/.claude-t3/${slot}` };
  if (mode === "shared") {
    // Managed Codex already creates a private login directory under the server's state root.
    return managed ? {} : { shadowHomePath: `~/.codex-t3/${slot}` };
  }
  // An overlay causes the server to prepare both directories before the first
  // CLI run. Neither directory is reused from a previously shared profile.
  const root = `~/.codex-t3-private/${slot}`;
  return { homePath: `${root}/home`, shadowHomePath: `${root}/login` };
}

/**
 * Keep the default CLI and explicit paths untouched. The environment, not the
 * browser, expands "~". Never infer a different profile for a saved custom path.
 */
export function providerAccountProfile(
  driver: string,
  instanceId: string,
  config: unknown,
  lockedKeys?: ReadonlySet<string>,
): ProviderAccountProfile | undefined {
  if (driver !== "codex" && driver !== "claudeAgent") return undefined;
  if (instanceId === driver || !/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(instanceId)) return undefined;
  if (lockedKeys?.has("homePath") || (driver === "codex" && lockedKeys?.has("shadowHomePath"))) {
    return undefined;
  }
  // Uppercase is legal in an instance id. Escape it so Work and work remain
  // separate on case-insensitive macOS volumes, too. Dots aren't legal in ids.
  const slot = instanceId.replace(/[A-Z]/g, (letter) => `.${letter.toLowerCase()}`);
  const profile: ProviderAccountProfile = { driver, slot, mode: "default" };
  const fields =
    config !== null && typeof config === "object" ? (config as Record<string, unknown>) : {};
  const home =
    typeof fields.homePath === "string" ? fields.homePath.trim() || undefined : undefined;
  const shadow =
    typeof fields.shadowHomePath === "string"
      ? fields.shadowHomePath.trim() || undefined
      : undefined;
  if (!home && !shadow) return profile;
  if (driver === "codex" && !home && shadow === profilePaths(profile, "shared").shadowHomePath) {
    return { ...profile, mode: "shared" };
  }
  const isolated = profilePaths(profile, "private");
  if (home === isolated.homePath && shadow === isolated.shadowHomePath) {
    return { ...profile, mode: "private" };
  }
  return undefined;
}
