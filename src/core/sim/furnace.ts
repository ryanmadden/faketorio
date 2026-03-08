import type { GameState, StoneFurnace } from '../types';
import { FURNACE_SMELT_TICKS } from './constants';
import { pushAlert } from './alerts';
import { consumeBurnerFuelTick } from './helpers';

function recipeForFurnace(furnace: StoneFurnace): 'iron_plate' | 'stone_brick' | null {
  if ((furnace.input.iron_ore ?? 0) > 0) return 'iron_plate';
  if ((furnace.input.stone ?? 0) > 0) return 'stone_brick';
  return null;
}

function startRecipe(furnace: StoneFurnace): void {
  if (furnace.activeRecipe !== null) return;

  const next = recipeForFurnace(furnace);
  if (!next) return;

  if (next === 'iron_plate') {
    furnace.input.iron_ore = (furnace.input.iron_ore ?? 0) - 1;
  } else {
    furnace.input.stone = (furnace.input.stone ?? 0) - 1;
  }

  furnace.activeRecipe = next;
  furnace.progress = 0;
}

function finishRecipe(furnace: StoneFurnace): void {
  if (furnace.activeRecipe === 'iron_plate') {
    furnace.output.iron_plate = (furnace.output.iron_plate ?? 0) + 1;
  } else if (furnace.activeRecipe === 'stone_brick') {
    furnace.output.stone_brick = (furnace.output.stone_brick ?? 0) + 1;
  }
  furnace.activeRecipe = null;
  furnace.progress = 0;
}

export function tickFurnace(_state: GameState, furnace: StoneFurnace): void {
  startRecipe(furnace);
  if (furnace.activeRecipe === null) {
    _state.noFuelAlertedEntityIds.delete(furnace.id);
    return;
  }

  if (!consumeBurnerFuelTick(furnace)) {
    if (!_state.noFuelAlertedEntityIds.has(furnace.id)) {
      _state.noFuelAlertedEntityIds.add(furnace.id);
      pushAlert(_state, 'entity_no_fuel', 'Stone furnace has no fuel.', {
        entityId: furnace.id,
        pos: [furnace.x, furnace.y],
      });
    }
    return;
  }
  _state.noFuelAlertedEntityIds.delete(furnace.id);

  furnace.progress += 1;
  if (furnace.progress >= FURNACE_SMELT_TICKS) {
    if (furnace.activeRecipe === 'iron_plate') {
      _state.productionTotals.iron_plate += 1;
    } else if (furnace.activeRecipe === 'stone_brick') {
      _state.productionTotals.stone_brick += 1;
    }
    finishRecipe(furnace);
  }
}
