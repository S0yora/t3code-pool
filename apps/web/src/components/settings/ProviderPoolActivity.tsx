import {
  type ProviderDriverKind,
  type ProviderInstanceId,
  type ProviderPoolConfig,
  ProviderPoolHubStatePayload,
  type ServerProvider,
} from "@t3tools/contracts";
import { formatDuration } from "@t3tools/shared/usageLimitsCopy";
import * as Schema from "effect/Schema";
import { useGT, useMessages } from "gt-react";
import { useEffect, useState } from "react";

import { useNowSecond } from "../../hooks/useNowSecond";
import {
  fetchEnvironmentPoolEndpoint,
  type PreparedEnvironmentConnection,
} from "../../lib/poolConnectSync";

export interface PoolAccount {
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly label: string;
  readonly status: ServerProvider["status"] | "unknown";
  readonly enabled: boolean;
}

interface PoolSnapshot extends ProviderPoolHubStatePayload {
  readonly receivedAtMs: number;
}

interface StatusResult {
  readonly connection: PreparedEnvironmentConnection;
  readonly revision: number;
  readonly status: PoolSnapshot | null;
}

const isPoolStatus = Schema.is(ProviderPoolHubStatePayload);

export function usePoolStatus(connection: PreparedEnvironmentConnection | null) {
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<StatusResult | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- connect, retry or recheck the first cooldown to expire; never poll idle devices
  useEffect(() => {
    if (!connection) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (data: unknown) => {
      if (cancelled) return;
      if (!isPoolStatus(data) || !Number.isFinite(new Date(data.updatedAtMs).getTime())) {
        setResult({ connection, revision, status: null });
        return;
      }
      // A connected device can have a different clock. Only compare timestamps
      // from that device, then count down the remaining interval locally.
      const cooldowns = data.cooldowns.filter((item) => item.untilMs > data.updatedAtMs);
      setResult({ connection, revision, status: { ...data, cooldowns, receivedAtMs: Date.now() } });
      const next = cooldowns.reduce((at, item) => Math.min(at, item.untilMs), Infinity);
      if (Number.isFinite(next)) {
        const delay = Math.min(Math.max(1000, next - data.updatedAtMs + 100), 2_147_483_647);
        timer = setTimeout(() => setRevision((value) => value + 1), delay);
      }
    };
    void fetchEnvironmentPoolEndpoint<unknown>(connection, "/api/pool-hub/status").then(
      ({ ok, data }) => finish(ok ? data : null),
      () => finish(null),
    );
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [connection, revision]);

  const current = result?.connection === connection && result.revision === revision ? result : null;
  return {
    status: current?.status ?? null,
    refreshing: connection !== null && current === null,
    failed: current?.status === null,
    refresh: () => setRevision((value) => value + 1),
  };
}

interface PoolActivityProps {
  readonly pool: ProviderPoolConfig;
  readonly accounts: ReadonlyMap<ProviderInstanceId, PoolAccount>;
  readonly status: PoolSnapshot;
}

function CooldownRemaining({ untilMs }: { readonly untilMs: number }) {
  const gt = useGT();
  const m = useMessages();
  const ms = untilMs - useNowSecond();
  if (ms <= 0) return null;
  const remaining = ms < 60_000 ? gt`${{ seconds: Math.ceil(ms / 1000) }}s` : formatDuration(ms, m);
  return <> · {remaining}</>;
}

export function ProviderPoolActivity({ pool, accounts, status }: PoolActivityProps) {
  const gt = useGT();
  const members = new Set(pool.memberInstanceIds);
  const cooldowns = status.cooldowns.filter((item) => members.has(item.instanceId));
  const cooling = new Set(cooldowns.map((item) => item.instanceId));
  const ready = pool.memberInstanceIds.filter((id) => {
    const member = accounts.get(id);
    return member?.enabled && member.status === "ready" && !cooling.has(id);
  }).length;
  const active = pool.memberInstanceIds.flatMap((id) => {
    const count = status.activeLeases[id] ?? 0;
    if (count < 1) return [];
    const name = accounts.get(id)?.label ?? id;
    return [count === 1 ? name : `${name} (×${count})`];
  });
  return (
    <div className="space-y-0.5 wrap-anywhere tabular-nums">
      <div>
        {gt`${{ ready }}/${{ total: pool.memberInstanceIds.length }} ready`}
        {active.length > 0 ? (
          <span className="text-foreground">
            {" "}
            · {gt`Active: ${{ accounts: active.join(", ") }}`}
          </span>
        ) : null}
      </div>
      {cooldowns.map((item) => (
        <div className="text-warning-foreground" key={item.instanceId}>
          {accounts.get(item.instanceId)?.label ?? item.instanceId} ·{" "}
          {item.reason === "usage_limit" ? gt`Usage limit reached` : gt`Cooldown`}
          <CooldownRemaining untilMs={status.receivedAtMs + (item.untilMs - status.updatedAtMs)} />
        </div>
      ))}
    </div>
  );
}
