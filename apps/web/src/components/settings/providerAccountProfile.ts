export interface ProviderAccountProfile {
  readonly key: "homePath" | "shadowHomePath";
  readonly path: string;
}

/**
 * Keep the default CLI and explicit paths untouched. The environment, not the
 * browser, expands "~". Codex can share sessions without sharing its login.
 */
export function providerAccountProfile(
  driver: string,
  instanceId: string,
  config: unknown,
  lockedKeys?: ReadonlySet<string>,
): ProviderAccountProfile | undefined {
  if (driver !== "codex" && driver !== "claudeAgent") return undefined;
  if (instanceId === driver || !/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(instanceId)) return undefined;
  const key = driver === "codex" ? "shadowHomePath" : "homePath";
  if (lockedKeys?.has(key) || lockedKeys?.has("homePath")) return undefined;

  // Uppercase is legal in an instance id. Escape it so Work and work remain
  // separate on case-insensitive macOS volumes, too. Dots aren't legal in ids.
  const slot = instanceId.replace(/[A-Z]/g, (letter) => `.${letter.toLowerCase()}`);
  const path = driver === "codex" ? `~/.codex-t3/${slot}` : `~/.claude-t3/${slot}`;
  if (config !== null && typeof config === "object") {
    const fields = config as Record<string, unknown>;
    if (driver === "codex" && typeof fields.homePath === "string" && fields.homePath.trim()) {
      return undefined;
    }
    const current = fields[key];
    if (typeof current === "string" && current.trim() && current !== path) return undefined;
  }
  return { key, path };
}
