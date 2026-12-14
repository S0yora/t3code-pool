import type {
  EnvironmentId,
  ProviderInstanceId,
  ProviderPoolConfig,
  ProviderPoolId,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { ChevronRightIcon, PencilIcon } from "lucide-react";
import type { ReactNode } from "react";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import { cn } from "../../lib/utils";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

const ClosedGroups = Schema.Array(Schema.String);

interface SidebarRowLike {
  readonly instanceId: ProviderInstanceId;
}

export function ProviderPoolSidebarGroups<TRow extends SidebarRowLike>({
  environmentId,
  rows,
  providerPools,
  onEditPool,
  selectedInstanceId,
  renderRow,
}: {
  readonly environmentId: EnvironmentId;
  readonly rows: ReadonlyArray<TRow>;
  readonly providerPools: Readonly<Record<ProviderPoolId, ProviderPoolConfig>> | undefined;
  readonly onEditPool: ((poolId: ProviderPoolId) => void) | undefined;
  readonly selectedInstanceId: ProviderInstanceId | null;
  readonly renderRow: (row: TRow) => ReactNode;
}) {
  const gt = useGT();
  const [closedGroups, setClosedGroups] = useLocalStorage(
    `t3code:provider-pools:closed:${environmentId}`,
    [],
    ClosedGroups,
  );

  const rowById = new Map(rows.map((row) => [row.instanceId, row]));
  const groups: Array<{
    readonly key: string;
    readonly members: ReadonlyArray<TRow>;
    readonly pool?: ProviderPoolConfig;
    readonly poolId?: ProviderPoolId;
  }> = [];

  // The router assigns overlapping members to the first enabled pool.
  const pools = Object.entries(providerPools ?? {}) as Array<[ProviderPoolId, ProviderPoolConfig]>;
  pools.sort(([, a], [, b]) => Number(b.enabled) - Number(a.enabled));
  for (const [poolId, pool] of pools) {
    const members: TRow[] = [];
    for (const memberId of pool.memberInstanceIds) {
      const row = rowById.get(memberId);
      if (!row) continue;
      rowById.delete(memberId);
      members.push(row);
    }
    if (members.length > 0) groups.push({ key: `pool:${poolId}`, poolId, pool, members });
  }

  if (groups.length === 0) return <>{rows.map(renderRow)}</>;
  if (rowById.size > 0) groups.push({ key: "unpooled", members: [...rowById.values()] });

  const setGroupOpen = (key: string, open: boolean) => {
    setClosedGroups((previous) => {
      const next = new Set(previous);
      if (open) next.delete(key);
      else next.add(key);
      return [...next];
    });
  };

  return (
    <>
      {groups.map(({ key, poolId, pool, members }) => {
        const selected = members.some((row) => row.instanceId === selectedInstanceId);
        const open = !closedGroups.includes(key);
        const name = pool?.displayName ?? gt`Unpooled`;
        const editLabel = gt`Edit pool: ${{ name }}`;
        return (
          <Collapsible key={key} open={open} onOpenChange={(next) => setGroupOpen(key, next)}>
            <div
              className={cn(
                "flex min-w-0 items-center pe-2 hover:bg-muted/25 sm:pe-3",
                selected && !open && "bg-muted/50",
              )}
            >
              <CollapsibleTrigger className="group flex min-h-10 min-w-0 flex-1 items-center gap-2 ps-3 pe-2 text-start text-xs font-medium text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:ps-4">
                <ChevronRightIcon
                  aria-hidden
                  className="size-3.5 shrink-0 transition-transform duration-150 group-data-panel-open:rotate-90 motion-reduce:transition-none"
                />
                {pool ? (
                  <ProviderInstanceIcon
                    driverKind={pool.driver}
                    displayName={name}
                    accentColor={pool.accentColor}
                    size="compact"
                  />
                ) : null}
                <span
                  className={cn(
                    "min-w-0 flex-1 truncate",
                    (selected || pool?.enabled) && "text-foreground",
                  )}
                >
                  {name}
                </span>
                {pool && !pool.enabled ? <span>{gt`Off`}</span> : null}
                <span className="shrink-0 tabular-nums">{members.length}</span>
              </CollapsibleTrigger>
              {poolId && onEditPool ? (
                <SharedTooltipTrigger
                  label={editLabel}
                  render={
                    <Button
                      variant="ghost-muted"
                      size="icon-xs"
                      aria-label={editLabel}
                      onClick={() => onEditPool(poolId)}
                    >
                      <PencilIcon />
                    </Button>
                  }
                />
              ) : null}
            </div>
            <CollapsiblePanel>
              <div className="divide-y divide-border/50 border-t border-border/50 ps-3">
                {members.map(renderRow)}
              </div>
            </CollapsiblePanel>
          </Collapsible>
        );
      })}
    </>
  );
}
