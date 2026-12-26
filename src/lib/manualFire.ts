import { useSyncExternalStore } from "react";
import { api } from "./api";

// Each connection has its own manual-fire state. Serialize commands so an off
// request made during an on request always reaches the controller afterwards.
const active = new Set<number>();
const pending = new Map<number, Promise<void>>();
const listeners = new Set<() => void>();
const notify = () => listeners.forEach(f => f());
export const manualFireActive = (session: number) => active.has(session);
export const waitForManualFire = (session: number) => pending.get(session) ?? Promise.resolve();

export function useManualFire(session: number) {
  return useSyncExternalStore(
    f => { listeners.add(f); return () => listeners.delete(f); },
    () => active.has(session),
  );
}

export function setManualFire(session: number, power: number | null): Promise<void> {
  const on = power !== null;
  if (active.has(session) === on) return pending.get(session) ?? Promise.resolve();
  if (on) active.add(session);
  else active.delete(session);
  notify();
  const before = pending.get(session) ?? Promise.resolve();
  const next = before.catch(() => {}).then(async () => {
    try {
      if (on) {
        // LightBurn selects G1 mode and sets power in a separate block.
        // Clear any previous power before enabling constant-power mode.
        await api.sendLine(session, "M3 S0");
        await api.sendLine(session, `G1 F100 S${power}`);
      } else {
        await api.sendLine(session, "S0");
        await api.sendLine(session, "G0");
        await api.sendLine(session, "M5");
      }
    } catch (e) {
      // If the command failed, try to turn the beam off and keep the state
      // visible as active when even that request could not be delivered.
      try {
        await api.sendLine(session, "M5");
        active.delete(session);
      } catch {
        active.add(session);
      }
      notify();
      throw e;
    }
  });
  pending.set(session, next);
  void next.finally(() => { if (pending.get(session) === next) pending.delete(session); }).catch(() => {});
  return next;
}

export function stopManualFire(session: number): Promise<void> {
  return active.has(session) ? setManualFire(session, null) : pending.get(session) ?? Promise.resolve();
}
