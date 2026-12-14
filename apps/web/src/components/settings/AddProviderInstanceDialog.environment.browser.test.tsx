import { EnvironmentId, ProviderDriverKind, type AcpRegistrySearchAgent } from "@t3tools/contracts";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";

const actions = vi.hoisted(() => ({
  toast: vi.fn(),
  onOpenChange: vi.fn(),
  canManageProviders: true,
}));
const settingsHooks = vi.hoisted(() => ({
  read: vi.fn(() => ({ providerInstances: {} })),
  mutate: vi.fn(),
  useMutation: vi.fn(),
}));
const preparedAgent = vi.hoisted((): AcpRegistrySearchAgent => ({
  id: "kilo",
  name: "Kilo Code",
  version: "4.2.0",
  description: "Kilo ACP agent",
  authors: ["Kilo"],
  license: "Apache-2.0",
  website: null,
  repository: null,
  icon: "https://cdn.agentclientprotocol.com/registry/v1/latest/kilo.svg",
  distribution: "binary",
  integrity: "sha256",
}));

vi.mock(import("@t3tools/client-runtime/state/runtime"), async (original) => ({
  ...(await original()),
  squashAtomCommandFailure: () => new Error("The settings update failed."),
}));
vi.mock(import("../../hooks/useSettings"), async (original) => ({
  ...(await original()),
  useEnvironmentSettings: settingsHooks.read as never,
  usePersistEnvironmentProviderInstanceMutation: settingsHooks.useMutation as never,
}));
vi.mock(import("../../state/session"), async (original) => {
  const hasScope = (environmentId: EnvironmentId, scope: string) =>
    environmentId === "remote-device" && scope === "providers:manage" && actions.canManageProviders;
  return {
    ...(await original()),
    useEnvironmentScope: hasScope as never,
    readEnvironmentScope: hasScope as never,
  };
});
vi.mock(import("../ui/toast"), async (original) => {
  const actual = await original();
  return { ...actual, toastManager: { ...actual.toastManager, add: actions.toast } };
});
vi.mock(import("./AcpRegistrySearchStep"), async (original) => ({
  ...(await original()),
  AcpRegistrySearchStep: ((props: {
    onPrepared: (agent: AcpRegistrySearchAgent) => void;
    onManualConfiguration: () => void;
    onLocalConfiguration: () => void;
  }) => (
    <div>
      <button type="button" onClick={() => props.onPrepared(preparedAgent)}>
        Use Kilo Code
      </button>
      <button type="button" onClick={props.onManualConfiguration}>
        Enter registry agent
      </button>
      <button type="button" onClick={props.onLocalConfiguration}>
        Use local command
      </button>
    </div>
  )) as never,
}));
vi.mock(import("./ProviderWizardAuthenticationStep"), async (original) => ({
  ...(await original()),
  ProviderWizardAuthenticationStep: (props: {
    environmentId: string;
    instanceId: string;
    onFinish: () => void;
  }) => (
    <section aria-label="Sign-in step">
      {props.environmentId}/{props.instanceId}
      <button type="button" onClick={props.onFinish}>
        Finish sign-in
      </button>
    </section>
  ),
}));

import { AddProviderInstanceDialog } from "./AddProviderInstanceDialog";

const remoteEnvironmentId = EnvironmentId.make("remote-device");

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const dialog = () => (
  <AddProviderInstanceDialog
    open
    environmentId={remoteEnvironmentId}
    environmentLabel="Remote device"
    onOpenChange={actions.onOpenChange}
  />
);
function button(label: string) {
  const found = [...document.querySelectorAll("button")].find(
    (element) => element.textContent?.trim() === label,
  );
  expect(found, `button ${label}`).toBeDefined();
  return found!;
}
const click = (label: string) => act(async () => button(label).click());
const input = (selector: string) => {
  const found = document.querySelector<HTMLInputElement>(selector);
  expect(found, selector).not.toBeNull();
  return found!;
};
async function type(selector: string, value: string) {
  await userEvent.fill(input(selector), value);
  await act(async () => input(selector).blur());
}
const signInStep = () => document.querySelector('[aria-label="Sign-in step"]');

function setup() {
  actions.canManageProviders = true;
  actions.toast.mockReset();
  actions.onOpenChange.mockReset();
  settingsHooks.read.mockReset().mockReturnValue({ providerInstances: {} });
  settingsHooks.mutate.mockReset().mockResolvedValue({ _tag: "Success", value: {} });
  settingsHooks.useMutation.mockReset().mockReturnValue(settingsHooks.mutate);
}

describe("AddProviderInstanceDialog environment routing", () => {
  it("adds a managed ChatGPT account atomically in the selected environment", async () => {
    setup();
    await using _screen = await render(dialog());
    await click("Sign in to Codex");
    await type('input[aria-label="Account name"]', "Studio");
    expect(settingsHooks.mutate).not.toHaveBeenCalled();
    await click("Continue");
    expect(settingsHooks.useMutation).toHaveBeenLastCalledWith(remoteEnvironmentId);
    expect(settingsHooks.mutate).toHaveBeenCalledExactlyOnceWith({
      operation: "create",
      instanceId: expect.stringMatching(/^codex_/),
      instance: {
        driver: "codex",
        enabled: true,
        displayName: "ChatGPT - Studio",
        config: { enabled: true, setupMode: "managed" },
      },
    });
  });

  it("chooses an unused identity for another account without replacing configured instances", async () => {
    setup();
    settingsHooks.read.mockReturnValue({
      providerInstances: { codex_2: { driver: "codex", enabled: false } },
    });
    await using _screen = await render(dialog());
    await click("Existing CLI");
    await click("Configure manually");
    await click("Next");
    expect(input("#add-provider-codex-shadowHomePath").value).toBe("~/.codex-t3/codex_3");
    await type("#add-provider-codex-binaryPath", "/opt/homebrew/bin/codex");
    await click("Back");
    await type("#add-provider-instance-id", "codex_work");
    await click("Next");
    expect(input("#add-provider-codex-shadowHomePath").value).toBe("~/.codex-t3/codex_work");
    await click("Add instance");
    expect(settingsHooks.mutate).toHaveBeenCalledWith({
      operation: "create",
      instanceId: "codex_work",
      instance: {
        driver: "codex",
        enabled: true,
        displayName: "Codex",
        config: {
          setupMode: "existing",
          binaryPath: "/opt/homebrew/bin/codex",
          shadowHomePath: "~/.codex-t3/codex_work",
        },
      },
    });
  });

  it("keeps CLI drafts across setup changes without sending them to Managed", async () => {
    setup();
    await using _screen = await render(dialog());
    await click("Configure manually");
    await type("#add-provider-label", "Lab");
    await click("Next");
    await click("Existing CLI");
    await type("#add-provider-codex-homePath", "~/my-codex");
    expect(input("#add-provider-codex-shadowHomePath").value).toBe("");
    await click("Managed");
    expect(document.querySelector("#add-provider-codex-homePath")).toBeNull();
    await click("Existing CLI");
    expect(input("#add-provider-codex-homePath").value).toBe("~/my-codex");
    await click("Managed");
    await page.getByRole("combobox", { name: "Account profile" }).click();
    await page.getByRole("option", { name: "Private profile" }).click();
    await click("Add instance");
    expect(settingsHooks.mutate).toHaveBeenCalledExactlyOnceWith({
      operation: "create",
      instanceId: "codex_lab",
      instance: {
        driver: "codex",
        displayName: "Lab",
        enabled: true,
        config: {
          setupMode: "managed",
          homePath: "~/.codex-t3-private/codex_lab/home",
          shadowHomePath: "~/.codex-t3-private/codex_lab/login",
        },
      },
    });
  });

  it("does not copy Codex paths or profile choices to a new Claude account", async () => {
    setup();
    await using _screen = await render(dialog());
    await click("Existing CLI");
    await click("Configure manually");
    await click("Next");
    await page.getByRole("combobox", { name: "Account profile" }).click();
    await page.getByRole("option", { name: "CLI default" }).click();
    expect(input("#add-provider-codex-shadowHomePath").value).toBe("");
    await type("#add-provider-codex-binaryPath", "/opt/homebrew/bin/codex");
    await click("Back");
    await click("Back");
    await page.getByRole("radio", { name: "Claude" }).click();
    await click("Next");
    await type("#add-provider-instance-id", "office");
    await click("Next");
    expect(input("#add-provider-claudeAgent-binaryPath").value).toBe("");
    expect(input("#add-provider-claudeAgent-homePath").value).toBe("~/.claude-t3/office");
    await click("Add instance");
    expect(settingsHooks.mutate).toHaveBeenCalledExactlyOnceWith({
      operation: "create",
      instanceId: "office",
      instance: {
        driver: "claudeAgent",
        displayName: "Claude",
        enabled: true,
        config: { homePath: "~/.claude-t3/office" },
      },
    });
  });

  it("awaits an atomic create before closing and retains prepared ACP metadata", async () => {
    setup();
    const mutation = deferred<{ readonly _tag: "Success"; readonly value: unknown }>();
    settingsHooks.mutate.mockReturnValueOnce(mutation.promise);
    await using _screen = await render(dialog());
    await click("Show more");
    await click("Use Kilo Code");

    expect(document.body.textContent).toContain("v4.2.0 · binary");
    await click("Continue to sign-in");
    expect(settingsHooks.mutate).toHaveBeenCalledWith({
      operation: "create",
      instanceId: "acpRegistry_kilo_code",
      instance: {
        driver: ProviderDriverKind.make("acpRegistry"),
        enabled: true,
        displayName: "Kilo Code",
        config: {
          agentId: "kilo",
          distribution: "auto",
          registryIconUrl: "https://cdn.agentclientprotocol.com/registry/v1/latest/kilo.svg",
        },
      },
    });
    expect(signInStep()).toBeNull();

    await act(async () => mutation.resolve({ _tag: "Success", value: {} }));
    expect(actions.onOpenChange).not.toHaveBeenCalled();
    expect(signInStep()?.textContent).toContain("remote-device/acpRegistry_kilo_code");
    expect(settingsHooks.mutate).toHaveBeenCalledTimes(1);
    await click("Finish sign-in");
    expect(actions.onOpenChange).toHaveBeenCalledWith(false);
  });

  it("creates a local command in the selected environment without a sign-in step", async () => {
    setup();
    await using _screen = await render(dialog());
    await click("Show more");
    await click("Use local command");
    await click("Next");
    expect(document.body.textContent).toContain("Executable is required.");
    expect(settingsHooks.mutate).not.toHaveBeenCalled();

    await type("#add-provider-acpRegistry-manual-commandPath", "dsh");
    const commandArgs = ["--profile", "acp", " literal $(value) ; ", ""];
    for (const [index, argument] of commandArgs.entries()) {
      await click("Add argument");
      if (argument) await type(`input[aria-label="Argument ${index + 1}"]`, argument);
    }
    await click("Add variable");
    await type('input[aria-label="Environment variable name 1"]', "DSH_PROFILE");
    await act(async () =>
      document
        .querySelector<HTMLButtonElement>(
          'button[aria-label="Mark environment variable DSH_PROFILE as sensitive"]',
        )!
        .click(),
    );
    await type('input[aria-label="Environment variable value 1"]', "work");
    await click("Next");
    await type("#add-provider-label", "Deepseek Harness");
    await click("Add instance");

    expect(settingsHooks.useMutation).toHaveBeenCalledWith(remoteEnvironmentId);
    expect(settingsHooks.mutate).toHaveBeenCalledWith({
      operation: "create",
      instanceId: "acpRegistry_deepseek_harness",
      instance: {
        driver: "acpRegistry",
        enabled: true,
        displayName: "Deepseek Harness",
        config: { source: "local", commandPath: "dsh", commandArgs },
        environment: [
          expect.objectContaining({ name: "DSH_PROFILE", value: "work", sensitive: false }),
        ],
      },
    });
    expect(actions.onOpenChange).toHaveBeenCalledWith(false);
    expect(signInStep()).toBeNull();
  });
});
