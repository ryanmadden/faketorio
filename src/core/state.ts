import type { GameState } from './types';
import { createInitialState } from './worldGen';

export function resetState(): GameState {
  return createInitialState();
}
