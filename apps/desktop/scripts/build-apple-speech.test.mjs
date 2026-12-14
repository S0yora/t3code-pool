import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";
import { speechDeveloperDir } from "./build-apple-speech.mjs";

it("picks the newest installed Xcode 26 for the macOS 15 runner's older default SDK", () => {
  const installed = ["Xcode_16.4.app", "Xcode_26.3.app", "Xcode_26.0.1.app", "Xcode_26.2.app"];
  expect(speechDeveloperDir("15.5", installed)).toBe(
    NodePath.join("/Applications", "Xcode_26.3.app", "Contents/Developer"),
  );
  expect(speechDeveloperDir("26.4", installed)).toBeUndefined();
});

it("supports a normal local Xcode install without guessing unrelated app paths", () => {
  expect(speechDeveloperDir("15.5", ["Xcode.app"])).toBe(
    NodePath.join("/Applications", "Xcode.app", "Contents/Developer"),
  );
  expect(speechDeveloperDir("15.5", ["Xcode_16.4.app", "Xcode_26-beta.app"])).toBeUndefined();
});
