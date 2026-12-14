import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";

// oxlint-disable-next-line t3code/no-global-process-runtime -- The Swift compiler targets the actual host; this script has no Effect runtime.
const hostArch = process.arch;
// oxlint-disable-next-line t3code/no-global-process-runtime -- The Speech framework exists only in the macOS SDK.
const hostPlatform = process.platform;

// macOS 15 hosts may keep Xcode 26 alongside the system default Xcode 16.
export function speechDeveloperDir(sdk, applications) {
  if (Number.parseInt(sdk, 10) >= 26) return undefined;
  const xcode =
    applications
      .filter((name) => /^Xcode_26(?:\.\d+)*\.app$/u.test(name))
      .sort((a, b) => a.localeCompare(b, "en", { numeric: true }))
      .at(-1) ?? applications.find((name) => name === "Xcode.app");
  return xcode ? NodePath.join("/Applications", xcode, "Contents/Developer") : undefined;
}

function speechBuildEnvironment() {
  // Never switch the user's active Xcode or override a deliberately selected toolchain.
  if (process.env.DEVELOPER_DIR) return process.env;
  const sdk = NodeChildProcess.execFileSync("xcrun", ["--sdk", "macosx", "--show-sdk-version"], {
    encoding: "utf8",
  });
  const dir = speechDeveloperDir(sdk, NodeFS.readdirSync("/Applications"));
  return dir ? { ...process.env, DEVELOPER_DIR: dir } : process.env;
}

function buildAppleSpeech() {
  const { values } = NodeUtil.parseArgs({
    options: { output: { type: "string" }, arch: { type: "string", default: hostArch } },
  });
  // A packaged application always includes the helper. Development can run without dictation.
  const required = values.output !== undefined;
  if (hostPlatform !== "darwin") {
    if (required) throw new Error("The Apple Speech helper can only be built on macOS.");
    return;
  }
  const targets = { arm64: ["arm64"], x64: ["x86_64"], universal: ["arm64", "x86_64"] }[
    values.arch
  ];
  if (targets === undefined) throw new Error(`Unsupported macOS architecture: ${values.arch}`);
  const root = NodeURL.fileURLToPath(new URL("../../../native/apple-speech/", import.meta.url));
  const sources = ["AppleSpeech.swift", "AppleSpeechEngine.swift"].map((file) =>
    NodePath.resolve(root, file),
  );
  const output = values.output ?? NodePath.resolve(root, "build", values.arch, "t3-apple-speech");
  let current = false;
  try {
    current =
      NodeFS.statSync(output).mtimeMs >=
      Math.max(
        ...sources.map((source) => NodeFS.statSync(source).mtimeMs),
        NodeFS.statSync(NodeURL.fileURLToPath(import.meta.url)).mtimeMs,
      );
  } catch {}
  if (!current) {
    NodeFS.mkdirSync(NodePath.dirname(output), { recursive: true });
    const temporary = `${output}.${process.pid}.tmp`;
    const slices = targets.map((target) => `${temporary}.${target}`);
    try {
      const env = speechBuildEnvironment();
      targets.forEach((target, index) =>
        NodeChildProcess.execFileSync(
          "xcrun",
          [
            "swiftc",
            "-O",
            "-swift-version",
            "5",
            "-parse-as-library",
            "-target",
            `${target}-apple-macos26.0`,
            ...sources,
            "-o",
            slices[index],
          ],
          { stdio: "inherit", env },
        ),
      );
      NodeChildProcess.execFileSync("xcrun", ["lipo", "-create", ...slices, "-output", temporary], {
        stdio: "inherit",
        env,
      });
      NodeFS.renameSync(temporary, output);
    } catch (cause) {
      if (required)
        throw new Error("Building the Apple Speech helper requires Xcode 26 or later.", { cause });
      console.warn(
        "Skipping the Apple Speech helper (needs Xcode 26 or later); on-device Mac dictation is unavailable in this build.",
      );
    } finally {
      for (const file of [temporary, ...slices]) NodeFS.rmSync(file, { force: true });
    }
  }
}

if (import.meta.main) buildAppleSpeech();
