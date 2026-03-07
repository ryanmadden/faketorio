import type { AlertKind, GameState } from '../types';

export function pushAlert(
  state: GameState,
  kind: AlertKind,
  message: string,
  options?: { entityId?: number; pos?: [number, number] },
): void {
  state.alerts.push({
    tick: state.tick,
    kind,
    message,
    entityId: options?.entityId,
    pos: options?.pos,
  });
}

export function getAlertsSince(state: GameState, sinceTick: number) {
  return state.alerts.filter((a) => a.tick > sinceTick);
}
