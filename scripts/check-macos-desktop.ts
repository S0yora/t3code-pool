#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off globalConsole:off
// With no DMG, build a disposable unsigned package for the current Mac. CI passes its exact DMG.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import * as HostProcess from "@t3tools/shared/HostProcess";

export function macSlice(platform: NodeJS.Platform, arch: string, expectedArch: string) {
  if (platform !== "darwin") throw new Error("This check requires macOS and Xcode 26 or newer.");
  if (expectedArch !== arch) throw new Error(`Use a native ${expectedArch} runner, not ${arch}.`);
  switch (arch) {
    case "arm64":
      return "arm64";
    case "x64":
      return "x86_64";
    default:
      throw new Error(`Unsupported desktop architecture: ${arch}`);
  }
}

export function onlyArtifact(directory: string, suffix: ".dmg" | ".app") {
  const files = NodeFS.readdirSync(directory).filter(
    (name) => !name.startsWith(".") && name.endsWith(suffix),
  );
  if (files.length !== 1) {
    throw new Error(`Expected one ${suffix} in ${directory}, found ${files.length}.`);
  }
  return NodePath.join(directory, files[0]!);
}

function checkMacDesktop() {
  const arch = HostProcess.Architecture.defaultValue();
  const { values } = NodeUtil.parseArgs({
    options: {
      dmg: { type: "string" },
      arch: { type: "string", default: arch },
      "expect-version": { type: "string" },
      "artifacts-dir": { type: "string" },
    },
  });
  const slice = macSlice(HostProcess.Platform.defaultValue(), arch, values.arch);
  const temp = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-mac-check-"));
  const mount = NodePath.join(temp, "mounted");
  const root = NodePath.resolve(import.meta.dirname, "..");
  const run = (binary: string, args: string[], env = process.env) =>
    NodeChildProcess.execFileSync(binary, args, { cwd: root, env, stdio: "inherit" });

  let mounted = false;
  try {
    let image = values.dmg ? NodePath.resolve(values.dmg) : null;
    if (!image) {
      const out = NodePath.join(temp, "build");
      run(
        process.execPath,
        [
          "scripts/build-desktop-artifact.ts",
          "--platform",
          "mac",
          "--target",
          "dmg",
          "--arch",
          arch,
          "--output-dir",
          out,
        ],
        {
          ...process.env,
          T3CODE_DESKTOP_SKIP_BUILD: "false",
          T3CODE_DESKTOP_SIGNED: "false",
          CSC_IDENTITY_AUTO_DISCOVERY: "false",
        },
      );
      image = onlyArtifact(out, ".dmg");
    }
    run("/usr/bin/hdiutil", ["attach", "-nobrowse", "-readonly", "-mountpoint", mount, image]);
    mounted = true;
    const bundle = NodePath.join(onlyArtifact(mount, ".app"), "Contents");
    const executableName = NodeChildProcess.execFileSync(
      "/usr/libexec/PlistBuddy",
      ["-c", "Print :CFBundleExecutable", NodePath.join(bundle, "Info.plist")],
      { encoding: "utf8" },
    ).trim();
    if (
      !executableName ||
      executableName.includes("/") ||
      executableName === "." ||
      executableName === ".."
    ) {
      throw new Error("Invalid CFBundleExecutable in the packaged app.");
    }
    const executable = NodePath.join(bundle, "MacOS", executableName);
    const speech = NodePath.join(bundle, "Resources/apple-speech/t3-apple-speech");
    for (const binary of [executable, speech]) {
      NodeFS.accessSync(binary, NodeFS.constants.X_OK);
      run("/usr/bin/xcrun", ["lipo", binary, "-verify_arch", slice]);
    }
    run(process.execPath, [
      "scripts/smoke-desktop-app.ts",
      "--executable",
      executable,
      "--check-cli",
      ...(values["expect-version"] ? ["--expect-version", values["expect-version"]] : []),
      ...(values["artifacts-dir"]
        ? ["--artifacts-dir", NodePath.resolve(values["artifacts-dir"])]
        : []),
    ]);
  } finally {
    // Never recurse into an image if unmounting it failed.
    if (mounted) run("/usr/bin/hdiutil", ["detach", mount]);
    NodeFS.rmSync(temp, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  try {
    checkMacDesktop();
  } catch (error) {
    console.error(
      "macOS desktop check failed:",
      error instanceof Error ? error.message : String(error),
    );
    process.exitCode = 1;
  }
}
