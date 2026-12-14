// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "@effect/vitest";
import { macSlice, onlyArtifact } from "./check-macos-desktop.ts";

describe("macOS desktop launch check", () => {
  it("verifies the matching Mach-O slice on Apple's native and Intel builds", () => {
    expect(macSlice("darwin", "arm64", "arm64")).toBe("arm64");
    expect(macSlice("darwin", "x64", "x64")).toBe("x86_64");
    expect(() => macSlice("darwin", "universal", "universal")).toThrow(
      "Unsupported desktop architecture",
    );
  });

  it("rejects a surrogate host before building or mounting anything", () => {
    expect(() => macSlice("linux", "x64", "x64")).toThrow("requires macOS");
    expect(() => macSlice("darwin", "arm64", "x64")).toThrow("native x64");
  });

  it("uses one exact image and application, ignoring resource forks but rejecting stale extras", () => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3 mac smoke "));
    try {
      expect(() => onlyArtifact(root, ".dmg")).toThrow("found 0");
      NodeFS.writeFileSync(NodePath.join(root, "._T3 Code.dmg"), "");
      const image = NodePath.join(root, "T3 Code.dmg");
      NodeFS.writeFileSync(image, "");
      expect(onlyArtifact(root, ".dmg")).toBe(image);
      const bundle = NodePath.join(root, "T3 Code.app");
      NodeFS.mkdirSync(bundle);
      expect(onlyArtifact(root, ".app")).toBe(bundle);
      NodeFS.writeFileSync(NodePath.join(root, "another.dmg"), "");
      expect(() => onlyArtifact(root, ".dmg")).toThrow("found 2");
    } finally {
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  });
});
