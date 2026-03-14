import type { BurnerMiningDrill, GameState } from "../types";
import { WORLD_SIZE } from "../types";
import { DRILL_MINE_TICKS } from "./constants";
import { pushAlert } from "./alerts";
import {
  consumeBurnerFuelTick,
  consumeResourceUnderDrill,
  drillMineItem,
  getEntityAt,
  getFrontPosition,
  tryInsertIntoEntity,
} from "./helpers";

function tryOutput(state: GameState, drill: BurnerMiningDrill): void {
  if (!drill.outputBuffer) return;

  const targetPos = getFrontPosition(drill);
  if (
    targetPos.x < 0 ||
    targetPos.y < 0 ||
    targetPos.x >= WORLD_SIZE ||
    targetPos.y >= WORLD_SIZE
  )
    return;

  const target = getEntityAt(state, targetPos.x, targetPos.y);
  if (!target) return;

  if (target.type === "transport_belt") {
    if (target.item === null) {
      target.item = drill.outputBuffer;
      drill.outputBuffer = null;
    }
    return;
  }

  if (tryInsertIntoEntity(target, drill.outputBuffer)) {
    drill.outputBuffer = null;
  }
}

export function tickDrill(state: GameState, drill: BurnerMiningDrill): void {
  tryOutput(state, drill);

  if (drill.outputBuffer !== null) {
    if (!state.outputBlockedEntityIds.has(drill.id)) {
      state.outputBlockedEntityIds.add(drill.id);
      pushAlert(
        state,
        "output_blocked",
        "The drill cannot output mined resources, either because there is no belt, furnace, or chest on its output square, or because the output entity is full.",
        { entityId: drill.id, pos: [drill.x, drill.y] }
      );
    }
  } else {
    state.outputBlockedEntityIds.delete(drill.id);
  }

  if (drill.outputBuffer !== null) return;
  const minedItem = drillMineItem(state, drill);
  if (!minedItem) {
    state.noFuelAlertedEntityIds.delete(drill.id);
    drill.progress = 0;
    return;
  }

  if (!consumeBurnerFuelTick(drill)) {
    if (!state.noFuelAlertedEntityIds.has(drill.id)) {
      state.noFuelAlertedEntityIds.add(drill.id);
      pushAlert(state, "entity_no_fuel", "Burner mining drill has no fuel.", {
        entityId: drill.id,
        pos: [drill.x, drill.y],
      });
    }
    return;
  }
  state.noFuelAlertedEntityIds.delete(drill.id);

  drill.progress += 1;
  if (drill.progress < DRILL_MINE_TICKS) return;

  if (!consumeResourceUnderDrill(state, minedItem.x, minedItem.y)) {
    drill.progress = 0;
    return;
  }

  if (state.world.resources[minedItem.y][minedItem.x] === null) {
    pushAlert(state, "resource_depleted", "Resource patch tile depleted.", {
      entityId: drill.id,
      pos: [drill.x, drill.y],
    });
  }

  drill.outputBuffer = minedItem.item;
  state.productionTotals[minedItem.item] += 1;
  drill.progress = 0;

  tryOutput(state, drill);
}
