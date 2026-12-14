import { describe, expect, it } from "vite-plus/test";

import { resolveWizardNavigation } from "./AddProviderInstanceDialog.logic";
import { profilePaths, providerAccountProfile } from "./providerAccountProfile";

describe("providerAccountProfile", () => {
  it("uses portable, case-safe account paths only for additional supported CLIs", () => {
    const codex = providerAccountProfile("codex", "work", {});
    const shared = profilePaths(codex, "shared");
    const other = profilePaths(providerAccountProfile("codex", "Work", {}), "shared");
    expect(shared).toEqual({ shadowHomePath: "~/.codex-t3/work" });
    expect(other.shadowHomePath?.toLowerCase()).not.toBe(shared.shadowHomePath);
    expect(profilePaths(codex, "shared", true)).toEqual({});
    expect(profilePaths(codex, "default")).toEqual({});
    const isolated = profilePaths(codex, "private");
    expect(isolated).toEqual({
      homePath: "~/.codex-t3-private/work/home",
      shadowHomePath: "~/.codex-t3-private/work/login",
    });
    expect(providerAccountProfile("codex", "work", isolated)?.mode).toBe("private");
    expect(providerAccountProfile("codex", "work", shared)?.mode).toBe("shared");
    expect(
      providerAccountProfile("codex", "work", { homePath: isolated.homePath }),
    ).toBeUndefined();
    expect(profilePaths(providerAccountProfile("claudeAgent", "work", {}), "private")).toEqual({
      homePath: "~/.claude-t3/work",
    });
    expect(providerAccountProfile("codex", "codex", {})).toBeUndefined();
    expect(providerAccountProfile("claudeAgent", "claudeAgent", {})).toBeUndefined();
    expect(providerAccountProfile("antigravity", "work", {})).toBeUndefined();
    expect(providerAccountProfile("codex", "../work", {})).toBeUndefined();
  });

  it("never offers to replace an explicit path or a policy-owned profile", () => {
    const locked = new Set(["shadowHomePath"]);
    expect(providerAccountProfile("codex", "work", {}, locked)).toBeUndefined();
    expect(
      providerAccountProfile("codex", "work", { homePath: "/Users/d/.codex" }),
    ).toBeUndefined();
    expect(
      providerAccountProfile("codex", "work", { shadowHomePath: "~/.private" }),
    ).toBeUndefined();
    expect(
      providerAccountProfile("claudeAgent", "work", { homePath: "~/.private" }),
    ).toBeUndefined();
  });
});

describe("resolveWizardNavigation", () => {
  const invalidId = { instanceIdError: "Instance ID is required." };

  // regression: #2813 the wizard advanced past an invalid instance id
  it("blocks Next from Identity to Config while the instance id is invalid", () => {
    expect(resolveWizardNavigation(1, 2, 3, invalidId)).toEqual({
      kind: "blocked",
      step: 1,
      error: "Instance ID is required.",
    });
  });
});
