import {
  ProviderDriverKind,
  type ProviderInstanceId,
  type ProviderPoolConfig,
  type ProviderPoolCooldownRecord,
  type ProviderPoolId,
  type ProviderPoolStrategy,
} from "@t3tools/contracts";
import { msg, useGT, useMessages } from "gt-react";
import { ChevronDownIcon, ChevronUpIcon, XIcon } from "lucide-react";
import { useId, useRef, useState } from "react";

import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { CheckboxMark } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import type { PoolAccount } from "./ProviderPoolActivity";
import { POOL_STRATEGIES, driverLabel, makePoolId } from "./providerPoolSettings.logic";
import { SettingsGroup } from "./SettingsGroup";
import { SettingsRow } from "./settingsLayout";

const ACCOUNT_STATUS_LABELS: Readonly<Record<string, string>> = {
  ready: msg("Ready"),
  disabled: msg("Disabled"),
  warning: msg("Limited"),
  error: msg("Unavailable"),
  unknown: msg("Not checked"),
};

export function PoolEditorDialog({
  open,
  onOpenChange,
  poolId,
  existingPool,
  existingPools,
  allAccounts,
  cooldowns,
  onSave,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly poolId: ProviderPoolId | null;
  readonly existingPool: ProviderPoolConfig | undefined;
  readonly existingPools: Readonly<Record<string, ProviderPoolConfig>>;
  readonly allAccounts: ReadonlyArray<PoolAccount>;
  readonly cooldowns: ReadonlyArray<ProviderPoolCooldownRecord>;
  readonly onSave: (
    poolId: ProviderPoolId,
    config: ProviderPoolConfig,
    onFailed: () => void,
  ) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const formId = useId();
  const [saving, setSaving] = useState(false);
  const cooldownById = new Map(cooldowns.map((item) => [item.instanceId, item]));
  const accountCountByDriver = new Map<ProviderDriverKind, number>();
  for (const acc of allAccounts) {
    accountCountByDriver.set(acc.driver, (accountCountByDriver.get(acc.driver) ?? 0) + 1);
  }
  const availableDrivers = (() => {
    const set = new Set<ProviderDriverKind>();
    for (const acc of allAccounts) set.add(acc.driver);
    if (existingPool) set.add(existingPool.driver);
    return [...set].sort((a, b) => {
      const countDiff = (accountCountByDriver.get(b) ?? 0) - (accountCountByDriver.get(a) ?? 0);
      if (countDiff !== 0) return countDiff;
      return driverLabel(a).localeCompare(driverLabel(b));
    });
  })();

  const otherPoolByMember = new Map<ProviderInstanceId, string>();
  for (const [id, pool] of Object.entries(existingPools) as Array<
    [ProviderPoolId, ProviderPoolConfig]
  >) {
    if (id === poolId) continue;
    for (const memberId of pool.memberInstanceIds) {
      if (!otherPoolByMember.has(memberId)) {
        otherPoolByMember.set(memberId, pool.displayName);
      }
    }
  }

  const defaultMembers = (kind: ProviderDriverKind) =>
    allAccounts
      .filter(
        (account) =>
          account.driver === kind && account.enabled && !otherPoolByMember.has(account.instanceId),
      )
      .map((account) => account.instanceId);
  const [driver, setDriver] = useState<ProviderDriverKind>(
    existingPool?.driver ?? availableDrivers[0] ?? ProviderDriverKind.make("codex"),
  );
  const [displayName, setDisplayName] = useState(
    existingPool?.displayName ?? `${driverLabel(driver)} Pool`,
  );
  const [selectedMembers, setSelectedMembers] = useState<Array<ProviderInstanceId>>(() =>
    existingPool ? [...existingPool.memberInstanceIds] : defaultMembers(driver),
  );
  const [strategy, setStrategy] = useState<ProviderPoolStrategy>(
    existingPool?.strategy ?? "least_used",
  );
  const [autoFailover, setAutoFailover] = useState(existingPool?.autoFailover ?? true);
  const [stickyThread, setStickyThread] = useState(existingPool?.stickyThread ?? true);

  const [query, setQuery] = useState("");
  const searchInput = useRef<HTMLInputElement>(null);
  const driverAccounts = allAccounts.filter((account) => account.driver === driver);
  const driverAccountById = new Map(
    driverAccounts.map((account) => [account.instanceId, account] as const),
  );
  const positions = new Map(selectedMembers.map((id, index) => [id, index]));
  // Retain unavailable members in the editor: otherwise a stale selection
  // looks unchecked while its ID is still included in the saved pool.
  const orderedAccounts: ReadonlyArray<PoolAccount> = [
    ...selectedMembers.map(
      (id) =>
        driverAccountById.get(id) ?? {
          instanceId: id,
          driver,
          label: id,
          status: "error" as const,
          enabled: false,
        },
    ),
    ...driverAccounts.filter((account) => !positions.has(account.instanceId)),
  ];
  const normalizedQuery = query.trim().toLowerCase();
  const matches = orderedAccounts.filter(
    (account) =>
      !normalizedQuery ||
      account.label.toLowerCase().includes(normalizedQuery) ||
      account.instanceId.toLowerCase().includes(normalizedQuery),
  );
  const allMatchesSelected = matches.every((account) => positions.has(account.instanceId));
  const toggleMatches = () => {
    const ids = new Set(matches.map((account) => account.instanceId));
    setSelectedMembers((current) =>
      allMatchesSelected
        ? current.filter((id) => !ids.has(id))
        : [...new Set([...current, ...ids])],
    );
  };
  const orderedStrategy = strategy === "priority" || strategy === "round_robin";
  const selectedStrategyEntry = POOL_STRATEGIES.find((item) => item.value === strategy);
  const selectedStrategyLabel = selectedStrategyEntry ? m(selectedStrategyEntry.label) : strategy;
  const selectedStrategyDescription = selectedStrategyEntry
    ? m(selectedStrategyEntry.description)
    : undefined;

  const toggleMember = (instanceId: ProviderInstanceId) => {
    setSelectedMembers((current) =>
      current.includes(instanceId)
        ? current.filter((id) => id !== instanceId)
        : [...current, instanceId],
    );
  };

  const moveMember = (instanceId: ProviderInstanceId, delta: -1 | 1) => {
    setSelectedMembers((current) => {
      const index = current.indexOf(instanceId);
      if (index === -1) return current;
      const targetIndex = index + delta;
      if (targetIndex < 0 || targetIndex >= current.length) return current;
      const next = [...current];
      const [moved] = next.splice(index, 1);
      if (moved === undefined) return current;
      next.splice(targetIndex, 0, moved);
      return next;
    });
  };

  const canSave =
    displayName.trim().length > 0 && selectedMembers.some((id) => driverAccountById.has(id));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{existingPool ? gt`Edit pool` : gt`New pool`}</DialogTitle>
          <DialogDescription>
            {gt`Selected accounts appear as one entry in the model picker.`}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            id={formId}
            aria-busy={saving}
            inert={saving}
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (!canSave || saving) return;
              const resolvedId = poolId ?? makePoolId(displayName.trim(), driver, existingPools);
              setSaving(true);
              onSave(
                resolvedId,
                {
                  driver,
                  displayName: displayName.trim(),
                  ...(existingPool?.accentColor ? { accentColor: existingPool.accentColor } : {}),
                  memberInstanceIds: selectedMembers,
                  strategy,
                  autoFailover,
                  stickyThread,
                  enabled: existingPool?.enabled ?? true,
                },
                () => setSaving(false),
              );
            }}
          >
            <SettingsGroup>
              <SettingsRow
                title={gt`Pool name`}
                control={
                  <Input
                    aria-label={gt`Pool name`}
                    value={displayName}
                    onChange={(event) => setDisplayName(event.target.value)}
                    placeholder={gt`e.g. Antigravity Pool`}
                    size="sm"
                    className="w-full @min-[32rem]/settings-row:w-60"
                    autoFocus
                  />
                }
              />

              <SettingsRow
                title={gt`Provider`}
                control={
                  <Select
                    value={driver}
                    onValueChange={(next) => {
                      if (!next) return;
                      const nextDriver = next as ProviderDriverKind;
                      const prevDefaultName = `${driverLabel(driver)} Pool`;
                      setDriver(nextDriver);
                      if (!displayName.trim() || displayName.trim() === prevDefaultName) {
                        setDisplayName(`${driverLabel(nextDriver)} Pool`);
                      }
                      setQuery("");
                      setSelectedMembers(defaultMembers(nextDriver));
                    }}
                  >
                    <SelectTrigger size="sm" aria-label={gt`Provider`}>
                      <SelectValue>{driverLabel(driver)}</SelectValue>
                    </SelectTrigger>
                    <SelectPopup align="end" alignItemWithTrigger={false}>
                      {availableDrivers.map((item) => {
                        const count = accountCountByDriver.get(item) ?? 0;
                        return (
                          <SelectItem key={item} value={item}>
                            {count > 0 ? `${driverLabel(item)} (${count})` : driverLabel(item)}
                          </SelectItem>
                        );
                      })}
                    </SelectPopup>
                  </Select>
                }
              />

              <SettingsRow
                title={gt`Routing`}
                description={selectedStrategyDescription}
                control={
                  <Select
                    value={strategy}
                    onValueChange={(next) => {
                      if (next) setStrategy(next as ProviderPoolStrategy);
                    }}
                  >
                    <SelectTrigger size="sm" aria-label={gt`Routing`}>
                      <SelectValue>{selectedStrategyLabel}</SelectValue>
                    </SelectTrigger>
                    <SelectPopup align="end" alignItemWithTrigger={false}>
                      {POOL_STRATEGIES.map((item) => (
                        <SelectItem key={item.value} value={item.value}>
                          {m(item.label)}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                }
              />
            </SettingsGroup>

            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2 px-1">
                <span className="text-xs font-medium text-muted-foreground">
                  {gt`Accounts (${{ count: selectedMembers.length }})`}
                </span>
                {matches.length > 0 ? (
                  <Button type="button" size="xs" variant="ghost-muted" onClick={toggleMatches}>
                    {normalizedQuery
                      ? allMatchesSelected
                        ? gt`Clear matches`
                        : gt`Select matches`
                      : allMatchesSelected
                        ? gt`Clear all`
                        : gt`Select all`}
                  </Button>
                ) : null}
              </div>

              {orderedAccounts.length > 4 || query ? (
                <div className="flex items-center gap-1">
                  <Input
                    ref={searchInput}
                    type="search"
                    size="sm"
                    value={query}
                    aria-label={gt`Search accounts`}
                    placeholder={gt`Search accounts`}
                    onChange={(event) => setQuery(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") event.preventDefault();
                      if (event.key === "Escape" && query) {
                        event.preventDefault();
                        event.stopPropagation();
                        setQuery("");
                      }
                    }}
                  />
                  {query ? (
                    <Button
                      variant="ghost-muted"
                      size="icon-xs"
                      aria-label={gt`Clear search`}
                      onClick={() => {
                        setQuery("");
                        searchInput.current?.focus();
                      }}
                    >
                      <XIcon />
                    </Button>
                  ) : null}
                </div>
              ) : null}

              {matches.length === 0 ? (
                <SettingsGroup>
                  <SettingsRow
                    title={
                      normalizedQuery
                        ? gt`No matching accounts.`
                        : gt`No accounts for this provider yet.`
                    }
                  />
                </SettingsGroup>
              ) : (
                <SettingsGroup className="max-h-56 overflow-y-auto overscroll-contain">
                  {matches.map((account) => {
                    const selectedIndex = positions.get(account.instanceId) ?? -1;
                    const checked = selectedIndex !== -1;
                    const otherPoolName = otherPoolByMember.get(account.instanceId);
                    const statusKey = !driverAccountById.has(account.instanceId)
                      ? "error"
                      : !account.enabled
                        ? "disabled"
                        : account.status;
                    const statusMsg = ACCOUNT_STATUS_LABELS[statusKey];
                    const cooldown = cooldownById.get(account.instanceId);
                    const statusText =
                      cooldown && account.enabled
                        ? cooldown.reason === "usage_limit"
                          ? gt`Usage limit reached`
                          : gt`Cooldown`
                        : statusMsg
                          ? m(statusMsg)
                          : statusKey;
                    const showSubId =
                      account.label.trim().toLowerCase() !==
                      String(account.instanceId).trim().toLowerCase();
                    const meta = otherPoolName
                      ? `${statusText} · ${gt`In ${{ pool: otherPoolName }}`}`
                      : statusText;
                    const showReorder =
                      orderedStrategy && checked && !normalizedQuery && selectedMembers.length > 1;

                    return (
                      <div
                        key={account.instanceId}
                        className={cn(
                          "flex w-full items-center justify-between gap-2 px-3 py-2.5 text-sm transition-colors hover:bg-muted/25 sm:px-4",
                          !account.enabled && "opacity-65",
                        )}
                      >
                        <button
                          type="button"
                          role="checkbox"
                          aria-checked={checked}
                          aria-label={account.label}
                          aria-description={meta}
                          onClick={() => toggleMember(account.instanceId)}
                          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-sm text-start outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                        >
                          <CheckboxMark checked={checked} />
                          {orderedStrategy ? (
                            <span className="w-5 shrink-0 text-end text-xs text-muted-foreground tabular-nums">
                              {checked ? `#${selectedIndex + 1}` : null}
                            </span>
                          ) : null}
                          <span className="min-w-0 flex-1">
                            <span className="block truncate font-medium text-foreground">
                              {account.label}
                            </span>
                            <span className="block truncate text-xs text-muted-foreground">
                              {meta}
                              {showSubId ? ` · ${account.instanceId}` : null}
                            </span>
                          </span>
                        </button>
                        <div className="flex shrink-0 items-center gap-1.5">
                          {showReorder ? (
                            <div className="flex items-center">
                              <Button
                                type="button"
                                size="icon-xs"
                                variant="ghost"
                                disabled={selectedIndex === 0}
                                aria-label={gt`Move ${{ account: account.label }} up`}
                                onClick={() => moveMember(account.instanceId, -1)}
                              >
                                <ChevronUpIcon className="size-3.5" />
                              </Button>
                              <Button
                                type="button"
                                size="icon-xs"
                                variant="ghost"
                                disabled={selectedIndex === selectedMembers.length - 1}
                                aria-label={gt`Move ${{ account: account.label }} down`}
                                onClick={() => moveMember(account.instanceId, 1)}
                              >
                                <ChevronDownIcon className="size-3.5" />
                              </Button>
                            </div>
                          ) : null}
                        </div>
                      </div>
                    );
                  })}
                </SettingsGroup>
              )}
            </div>
            <SettingsGroup>
              <SettingsRow
                title={gt`Auto-failover`}
                description={gt`Try the next account automatically when one hits a rate limit.`}
                control={
                  <Switch
                    aria-label={gt`Auto-failover`}
                    checked={autoFailover}
                    onCheckedChange={setAutoFailover}
                  />
                }
              />

              <SettingsRow
                title={gt`Keep thread on same account`}
                description={gt`Reuse the same account inside a thread unless it hits a limit or fails.`}
                control={
                  <Switch
                    aria-label={gt`Keep thread on same account`}
                    checked={stickyThread}
                    onCheckedChange={setStickyThread}
                  />
                }
              />
            </SettingsGroup>
          </form>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {gt`Cancel`}
          </Button>
          <Button type="submit" form={formId} disabled={!canSave || saving}>
            {saving ? gt`Saving…` : existingPool ? gt`Save changes` : gt`Create pool`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
