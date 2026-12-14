import { useAtomValue } from "@effect/atom-react";
import { resolveProviderInstanceDisplayName } from "@t3tools/client-runtime/state/provider-instance-display";
import {
  AuthProvidersManageScope,
  isProviderAvailable,
  type EnvironmentId,
  type ProviderDriverKind,
  type ProviderInstanceConfig,
  type ProviderInstanceId,
  type ProviderPoolConfig,
  type ProviderPoolId,
  type ProviderPoolSyncMode,
  type ServerProvider,
  type UnifiedSettings,
  isSecretReference,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { T, useGT, useMessages } from "gt-react";
import {
  ChevronRightIcon,
  CloudDownloadIcon,
  CloudUploadIcon,
  PlusIcon,
  XIcon,
} from "lucide-react";
import { useState, useSyncExternalStore } from "react";

import { useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import {
  fetchEnvironmentPoolEndpoint,
  getDirectAutoSyncEnabled,
  setDirectAutoSyncEnabled,
  setLastSyncedFingerprint,
  subscribeDirectAutoSyncEnabled,
  syncProvidersBetweenEnvironments,
} from "../../lib/poolConnectSync";
import { useConnectedEnvironmentIds, useEnvironments } from "../../state/environments";
import { environmentServerConfigsAtom } from "../../state/server";
import {
  readEnvironmentScope,
  readPreparedConnection,
  usePreparedConnection,
} from "../../state/session";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { RefreshIcon } from "../ui/refresh-icon";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { ProviderLastChecked } from "./ProviderLastChecked";
import { ProviderPoolActivity, type PoolAccount, usePoolStatus } from "./ProviderPoolActivity";
import { useSearchableSetting } from "./settingsSearch";
import { PoolEditorDialog } from "./ProviderPoolEditor";
import { POOL_STRATEGIES, driverLabel, makePoolId } from "./providerPoolSettings.logic";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { DraftInput } from "../ui/draft-input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { SecretInput } from "./SecretInput";
import { SettingsRow, SettingsSection } from "./settingsLayout";

interface PoolSyncActionResponse {
  readonly ok: boolean;
  readonly detail: string;
  readonly updatedAtMs?: number;
}

function isConfiguredSecret(value: unknown): boolean {
  if (isSecretReference(value)) return true;
  return typeof value === "string" && value.trim().length > 0;
}

export function ProviderPoolsSettings({
  environmentId,
  environmentLabel,
  settings,
  providers,
  editable,
  editingPool,
  openPoolEditor,
  closePoolEditor,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly settings: UnifiedSettings;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly editable: boolean;
  readonly editingPool: { readonly poolId: ProviderPoolId | null } | null;
  readonly openPoolEditor: (id: ProviderPoolId | null) => void;
  readonly closePoolEditor: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const prepared = Option.getOrNull(usePreparedConnection(environmentId));

  const pools = settings.providerPools ?? {};
  const sync = settings.providerPoolSync;
  const poolEntries = Object.entries(pools) as Array<[ProviderPoolId, ProviderPoolConfig]>;

  const tokenConfigured = isConfiguredSecret(sync.syncToken);
  const passphraseConfigured = isConfiguredSecret(sync.syncPassphrase);

  const searchableSetting = useSearchableSetting();
  const showStatus = poolEntries.length > 0 || sync.enabled;
  const { status, refreshing, failed, refresh } = usePoolStatus(showStatus ? prepared : null);
  const [busyAction, setBusyAction] = useState<"push" | "pull" | "sync" | null>(null);
  const [busyDirectPeerKey, setBusyDirectPeerKey] = useState<string | null>(null);
  const [syncAdvancedOpen, setSyncAdvancedOpen] = useState(
    () => !tokenConfigured || !passphraseConfigured,
  );
  const { environments } = useEnvironments();
  const connectedEnvironmentIds = useConnectedEnvironmentIds();
  const serverConfigsByEnv = useAtomValue(environmentServerConfigsAtom);
  const directAutoSyncEnabled = useSyncExternalStore(
    subscribeDirectAutoSyncEnabled,
    getDirectAutoSyncEnabled,
    () => true,
  );

  const peerEnvironments = environments.filter(
    (env) =>
      env.environmentId !== environmentId &&
      connectedEnvironmentIds.includes(env.environmentId) &&
      readEnvironmentScope(env.environmentId, AuthProvidersManageScope),
  );

  const runDirectPeerSync = async (
    direction: "pull" | "push",
    peerId: EnvironmentId,
    peerLabel: string,
  ) => {
    if (!editable || !prepared || busyDirectPeerKey !== null) return;
    const peerPrepared = readPreparedConnection(peerId);
    if (!peerPrepared) {
      toastManager.add({
        type: "error",
        title: gt`Direct sync`,
        description: gt`${{ peer: peerLabel }} is not connected.`,
      });
      return;
    }
    const key = `${direction}:${peerId}`;
    setBusyDirectPeerKey(key);
    const sourcePrepared = direction === "pull" ? peerPrepared : prepared;
    const targetPrepared = direction === "pull" ? prepared : peerPrepared;
    const res = await syncProvidersBetweenEnvironments(sourcePrepared, targetPrepared).catch(
      () => null,
    );
    setBusyDirectPeerKey(null);
    if (res?.ok && res.fingerprint) {
      const srcId = direction === "pull" ? peerId : environmentId;
      const dstId = direction === "pull" ? environmentId : peerId;
      setLastSyncedFingerprint(srcId, dstId, res.fingerprint);
    }
    toastManager.add({
      type: res?.ok ? "success" : "error",
      title: !res?.ok
        ? gt`Direct sync`
        : direction === "pull"
          ? gt`Pulled from ${{ peer: peerLabel }}`
          : gt`Pushed to ${{ peer: peerLabel }}`,
      description: res?.detail ?? gt`Request failed.`,
    });
    if (res?.ok) {
      refresh();
    }
  };

  const accounts = (() => {
    const map = new Map<ProviderInstanceId, PoolAccount>();
    for (const provider of providers) {
      map.set(provider.instanceId, {
        instanceId: provider.instanceId,
        driver: provider.driver,
        label: resolveProviderInstanceDisplayName(provider),
        status:
          provider.installed &&
          isProviderAvailable(provider) &&
          provider.auth.status !== "unauthenticated"
            ? provider.status
            : "error",
        enabled: provider.enabled,
      });
    }
    for (const [id, cfg] of Object.entries(settings.providerInstances ?? {}) as Array<
      [ProviderInstanceId, ProviderInstanceConfig]
    >) {
      if (!map.has(id)) {
        map.set(id, {
          instanceId: id,
          driver: cfg.driver,
          label: cfg.displayName?.trim() || id,
          status: "unknown",
          enabled: cfg.enabled !== false,
        });
      }
    }
    return map;
  })();
  const allAccounts = [...accounts.values()];

  const pooledMemberSet = new Set<ProviderInstanceId>();
  for (const [, pool] of poolEntries) {
    for (const id of pool.memberInstanceIds) {
      pooledMemberSet.add(id);
    }
  }

  const quickPoolSuggestions = (() => {
    const byDriver = new Map<ProviderDriverKind, Array<ProviderInstanceId>>();
    for (const account of allAccounts) {
      if (!account.enabled || pooledMemberSet.has(account.instanceId)) continue;
      const list = byDriver.get(account.driver) ?? [];
      list.push(account.instanceId);
      byDriver.set(account.driver, list);
    }
    return [...byDriver.entries()].filter(([, ids]) => ids.length >= 2);
  })();

  const runSyncAction = async (action: "push" | "pull" | "sync") => {
    if (!editable || !prepared || busyAction !== null) return;
    setBusyAction(action);
    const res = await fetchEnvironmentPoolEndpoint<PoolSyncActionResponse>(
      prepared,
      "/api/pool-hub/sync",
      {
        method: "POST",
        body: JSON.stringify({ action }),
      },
    ).catch(() => null);
    setBusyAction(null);
    const succeeded = res?.ok && res.data?.ok === true;
    const detail = res?.data?.detail ?? (succeeded ? gt`Done.` : gt`Request failed.`);
    toastManager.add({
      type: succeeded ? "success" : "error",
      title:
        action === "push" ? gt`Push vault` : action === "pull" ? gt`Pull vault` : gt`Pool sync`,
      description: detail,
    });
    if (succeeded) {
      refresh();
    }
  };

  return (
    <>
      <SettingsSection
        {...searchableSetting("account-pools")}
        titleAction={
          editable && allAccounts.length > 0 ? (
            <SharedTooltipTrigger
              label={gt`Add pool`}
              render={
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={gt`Add pool`}
                  onClick={() => openPoolEditor(null)}
                >
                  <PlusIcon />
                </Button>
              }
            />
          ) : null
        }
        headerAction={
          showStatus && prepared ? (
            <SharedTooltipTrigger
              label={gt`Refresh pool status`}
              render={
                <Button
                  size="xs"
                  variant="ghost-muted"
                  disabled={refreshing}
                  aria-busy={refreshing}
                  onClick={refresh}
                  aria-label={gt`Refresh pool status`}
                >
                  <RefreshIcon refreshing={refreshing} />
                  <span className={failed ? undefined : "hidden sm:inline"}>
                    {refreshing ? (
                      gt`Refreshing…`
                    ) : failed ? (
                      gt`Retry`
                    ) : status ? (
                      <ProviderLastChecked
                        lastCheckedAt={new Date(status.receivedAtMs).toISOString()}
                      />
                    ) : null}
                  </span>
                </Button>
              }
            />
          ) : null
        }
      >
        {failed ? (
          <div role="status" className="px-3 py-2.5 text-xs text-warning-foreground sm:px-4">
            {gt`Couldn't refresh pool status.`}
          </div>
        ) : null}
        {poolEntries.length === 0 && (!editable || quickPoolSuggestions.length === 0) ? (
          <SettingsRow
            title={gt`No pools yet.`}
            description={
              editable
                ? gt`Add two or more accounts above, then group them into a pool.`
                : undefined
            }
          />
        ) : null}
        {poolEntries.map(([poolId, pool]) => {
          const strategyEntry = POOL_STRATEGIES.find((item) => item.value === pool.strategy);
          const strategyLabel = strategyEntry ? m(strategyEntry.label) : pool.strategy;

          return (
            <SettingsRow
              key={poolId}
              title={
                <span className="inline-flex min-w-0 max-w-full items-center gap-2">
                  <ProviderInstanceIcon
                    driverKind={pool.driver}
                    displayName={pool.displayName}
                    size="compact"
                  />
                  <span className="wrap-anywhere">{pool.displayName}</span>
                </span>
              }
              description={`${driverLabel(pool.driver)} · ${strategyLabel}`}
              status={
                !pool.enabled ? (
                  gt`Off`
                ) : status ? (
                  <ProviderPoolActivity pool={pool} accounts={accounts} status={status} />
                ) : !prepared ? (
                  gt`Not checked`
                ) : null
              }
              control={
                editable ? (
                  <div className="flex items-center gap-1.5">
                    <Switch
                      checked={pool.enabled}
                      aria-label={gt`Enable ${{ name: pool.displayName }}`}
                      onCheckedChange={(checked) =>
                        updateSettings({
                          providerPools: {
                            [poolId]: { ...pool, enabled: checked },
                          },
                        })
                      }
                    />
                    <Button size="xs" variant="ghost" onClick={() => openPoolEditor(poolId)}>
                      {gt`Edit`}
                    </Button>
                    <RemovePoolButton
                      label={pool.displayName}
                      onConfirm={() => updateSettings({ providerPools: { [poolId]: null } })}
                    />
                  </div>
                ) : null
              }
            />
          );
        })}
        {editable && quickPoolSuggestions.length > 0
          ? quickPoolSuggestions.map(([driver, ids]) => (
              <SettingsRow
                key={`suggest-${driver}`}
                title={gt`${{ count: ids.length }} ${{ driver: driverLabel(driver) }} accounts not in a pool`}
                description={gt`Combine them into one entry with automatic failover.`}
                control={
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => {
                      const displayName = `${driverLabel(driver)} Pool`;
                      const poolId = makePoolId(displayName, driver, pools);
                      updateSettings({
                        providerPools: {
                          [poolId]: {
                            driver,
                            displayName,
                            memberInstanceIds: ids,
                            strategy: "least_used",
                            autoFailover: true,
                            stickyThread: true,
                            enabled: true,
                          },
                        },
                      });
                    }}
                  >
                    {gt`Create pool`}
                  </Button>
                }
              />
            ))
          : null}
      </SettingsSection>

      <SettingsSection {...searchableSetting("pool-sync")}>
        <SettingsRow
          title={gt`Auto-sync via T3 Connect`}
          description={gt`Copy providers, pools and sign-ins from your connected Hub to this device.`}
          control={
            <Switch
              disabled={!editable}
              aria-label={gt`Auto-sync via T3 Connect`}
              checked={directAutoSyncEnabled}
              onCheckedChange={(checked) => setDirectAutoSyncEnabled(checked)}
            />
          }
        />

        {peerEnvironments.map((peer) => {
          const peerConfig = serverConfigsByEnv.get(peer.environmentId);
          const peerIsHub =
            Boolean(peerConfig?.settings.providerPoolSync.enabled) &&
            peerConfig?.settings.providerPoolSync.mode === "hub";
          return (
            <SettingsRow
              key={`direct-peer-${peer.environmentId}`}
              title={peerIsHub ? gt`${{ peer: peer.label }} (Hub)` : peer.label}
              description={gt`Transfer all providers, pools, Codex & Antigravity logins directly over T3 Connect.`}
              control={
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={!editable || !prepared || busyDirectPeerKey !== null}
                    onClick={() => void runDirectPeerSync("pull", peer.environmentId, peer.label)}
                  >
                    <CloudDownloadIcon className="size-3" aria-hidden />
                    {busyDirectPeerKey === `pull:${peer.environmentId}`
                      ? gt`Pulling...`
                      : gt`Pull here`}
                  </Button>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={!editable || !prepared || busyDirectPeerKey !== null}
                    onClick={() => void runDirectPeerSync("push", peer.environmentId, peer.label)}
                  >
                    <CloudUploadIcon className="size-3" aria-hidden />
                    {busyDirectPeerKey === `push:${peer.environmentId}`
                      ? gt`Pushing...`
                      : gt`Push there`}
                  </Button>
                </div>
              }
            />
          );
        })}

        <SettingsRow
          title={gt`Sync across devices`}
          description={gt`Share cooldowns and encrypted account bundles between ${{ environment: environmentLabel }} and your other devices.`}
          control={
            <Switch
              aria-label={gt`Sync across devices`}
              checked={sync.enabled}
              disabled={!editable}
              onCheckedChange={(checked) => {
                updateSettings({ providerPoolSync: { enabled: checked } });
                if (checked && (!tokenConfigured || !passphraseConfigured)) {
                  setSyncAdvancedOpen(true);
                }
              }}
            />
          }
        />

        {sync.enabled ? (
          <>
            <SettingsRow
              title={gt`Role`}
              description={
                sync.mode === "hub"
                  ? gt`Hosts the sync API and stores the encrypted vault.`
                  : gt`Syncs cooldowns and accounts with your Hub.`
              }
              control={
                <Select
                  value={sync.mode}
                  disabled={!editable}
                  onValueChange={(value) => {
                    if (value === "hub" || value === "client") {
                      updateSettings({
                        providerPoolSync: { mode: value as ProviderPoolSyncMode },
                      });
                    }
                  }}
                >
                  <SelectTrigger size="sm" aria-label={gt`Role`}>
                    <SelectValue>{sync.mode === "hub" ? gt`Hub (server)` : gt`Client`}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup align="end" alignItemWithTrigger={false}>
                    <SelectItem value="hub">{gt`Hub (server)`}</SelectItem>
                    <SelectItem value="client">{gt`Client`}</SelectItem>
                  </SelectPopup>
                </Select>
              }
            />

            {sync.mode === "client" ? (
              <SettingsRow
                title={gt`Hub URL`}
                description={gt`URL of your Hub server.`}
                control={
                  <DraftInput
                    size="sm"
                    aria-label={gt`Hub URL`}
                    className="w-full @min-[32rem]/settings-row:w-64"
                    disabled={!editable}
                    placeholder="https://my-server.ts.net:3773"
                    value={sync.hubUrl}
                    onCommit={(next) =>
                      updateSettings({ providerPoolSync: { hubUrl: next.trim() } })
                    }
                  />
                }
              />
            ) : null}

            <SettingsRow
              title={gt`Vault actions`}
              description={
                status?.bundleUpdatedAtMs
                  ? gt`Vault updated ${{ time: new Date(status.bundleUpdatedAtMs).toLocaleString() }} · ${{ cooldowns: status.cooldowns.length }} on cooldown.`
                  : sync.mode === "hub"
                    ? gt`Save this Hub's pools and accounts to the encrypted vault.`
                    : gt`Push from your main device, then pull on another.`
              }
              control={
                <div className="flex flex-wrap items-center gap-1.5">
                  {sync.mode === "client" ? (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={!editable || !prepared || busyAction !== null}
                      onClick={() => void runSyncAction("sync")}
                    >
                      <RefreshIcon refreshing={busyAction === "sync"} />
                      {gt`Sync`}
                    </Button>
                  ) : null}
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={!editable || !prepared || busyAction !== null}
                    onClick={() => void runSyncAction("push")}
                  >
                    <CloudUploadIcon className="size-3" aria-hidden />
                    {gt`Push vault`}
                  </Button>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={!editable || !prepared || busyAction !== null}
                    onClick={() => void runSyncAction("pull")}
                  >
                    <CloudDownloadIcon className="size-3" aria-hidden />
                    {gt`Pull vault`}
                  </Button>
                </div>
              }
            />

            <Collapsible open={syncAdvancedOpen} onOpenChange={setSyncAdvancedOpen}>
              <CollapsibleTrigger className="group flex min-h-10 w-full items-center gap-1.5 rounded-b-xl px-3 text-left text-xs font-medium text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-panel-open:rounded-none sm:px-4">
                <ChevronRightIcon
                  aria-hidden
                  className="size-3.5 shrink-0 transition-transform duration-150 group-data-panel-open:rotate-90 motion-reduce:transition-none"
                />
                <T>Advanced</T>
              </CollapsibleTrigger>
              <CollapsiblePanel>
                <div className="border-t border-border/50 *:not-first:border-t *:not-first:border-border/50">
                  <SettingsRow
                    title={gt`Sync token`}
                    description={gt`Shared token for Hub API access.`}
                    control={
                      <div className="flex items-center gap-1.5">
                        <SecretInput
                          size="sm"
                          className="w-full @min-[32rem]/settings-row:w-56"
                          disabled={!editable}
                          aria-label={gt`Sync token`}
                          configured={tokenConfigured}
                          value=""
                          onCommit={(next) =>
                            updateSettings({ providerPoolSync: { syncToken: next } })
                          }
                        />
                        {editable && tokenConfigured ? (
                          <Button
                            size="icon-xs"
                            variant="ghost"
                            aria-label={gt`Clear sync token`}
                            onClick={() => updateSettings({ providerPoolSync: { syncToken: "" } })}
                          >
                            <XIcon className="size-3.5" aria-hidden />
                          </Button>
                        ) : null}
                      </div>
                    }
                  />

                  <SettingsRow
                    title={gt`Vault passphrase`}
                    description={gt`Encrypts synced accounts with AES-256-GCM. Use the same passphrase on every device.`}
                    control={
                      <div className="flex items-center gap-1.5">
                        <SecretInput
                          size="sm"
                          className="w-full @min-[32rem]/settings-row:w-56"
                          disabled={!editable}
                          aria-label={gt`Vault passphrase`}
                          configured={passphraseConfigured}
                          value=""
                          onCommit={(next) =>
                            updateSettings({ providerPoolSync: { syncPassphrase: next } })
                          }
                        />
                        {editable && passphraseConfigured ? (
                          <Button
                            size="icon-xs"
                            variant="ghost"
                            aria-label={gt`Clear vault passphrase`}
                            onClick={() =>
                              updateSettings({ providerPoolSync: { syncPassphrase: "" } })
                            }
                          >
                            <XIcon className="size-3.5" aria-hidden />
                          </Button>
                        ) : null}
                      </div>
                    }
                  />

                  <SettingsRow
                    title={gt`Include account tokens`}
                    description={gt`Sync saved provider tokens along with pool settings.`}
                    control={
                      <Switch
                        aria-label={gt`Include account tokens`}
                        checked={sync.syncCredentials}
                        disabled={!editable}
                        onCheckedChange={(checked) =>
                          updateSettings({ providerPoolSync: { syncCredentials: checked } })
                        }
                      />
                    }
                  />
                </div>
              </CollapsiblePanel>
            </Collapsible>
          </>
        ) : null}
      </SettingsSection>

      {editingPool && editable ? (
        <PoolEditorDialog
          open
          onOpenChange={(open) => {
            if (!open) closePoolEditor();
          }}
          poolId={editingPool.poolId}
          existingPool={editingPool.poolId ? pools[editingPool.poolId] : undefined}
          existingPools={pools}
          allAccounts={allAccounts}
          cooldowns={status?.cooldowns ?? []}
          onSave={(poolId, config, onFailed) => {
            updateSettings(
              { providerPools: { [poolId]: config } },
              { onSaved: closePoolEditor, onFailed },
            );
          }}
        />
      ) : null}
    </>
  );
}

function RemovePoolButton({
  label,
  onConfirm,
}: {
  readonly label: string;
  readonly onConfirm: () => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="xs" variant="ghost" onClick={() => setOpen(true)}>
        {gt`Remove`}
      </Button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{gt`Remove ${{ name: label }}?`}</AlertDialogTitle>
            <AlertDialogDescription>
              {gt`The accounts themselves stay untouched and will show up separately again.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>{gt`Cancel`}</AlertDialogClose>
            <Button
              variant="destructive"
              onClick={() => {
                onConfirm();
                setOpen(false);
              }}
            >
              {gt`Remove pool`}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}
