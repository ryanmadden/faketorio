import type { BurnerInserter, GameState, ItemType, StoneFurnace } from '../types';
import { INSERTER_COOLDOWN_TICKS } from './constants';
import { pushAlert } from './alerts';
import {
  consumeBurnerFuelTick,
  getBackPosition,
  getEntityAt,
  getFrontPosition,
  takeAnyFromChest,
  tryInsertIntoEntity,
} from './helpers';
import { getEntityPorts } from '../ports';

function takeFromFurnace(furnace: StoneFurnace): ItemType | null {
  if ((furnace.output.iron_plate ?? 0) > 0) {
    furnace.output.iron_plate = (furnace.output.iron_plate ?? 0) - 1;
    return 'iron_plate';
  }

  if ((furnace.output.stone_brick ?? 0) > 0) {
    furnace.output.stone_brick = (furnace.output.stone_brick ?? 0) - 1;
    return 'stone_brick';
  }

  return null;
}

function takeFromSource(state: GameState, x: number, y: number): ItemType | null {
  const source = getEntityAt(state, x, y);
  if (!source) return null;

  if (source.type === 'transport_belt') {
    const item = source.item;
    source.item = null;
    return item;
  }

  if (source.type === 'burner_mining_drill') {
    const item = source.outputBuffer;
    source.outputBuffer = null;
    return item;
  }

  if (source.type === 'stone_furnace') {
    return takeFromFurnace(source);
  }

  if (source.type === 'iron_chest') {
    return takeAnyFromChest(source);
  }

  return null;
}

function putToTarget(state: GameState, x: number, y: number, item: ItemType): boolean {
  const target = getEntityAt(state, x, y);
  if (!target) return false;

  if (target.type === 'transport_belt') {
    if (target.item !== null) return false;
    target.item = item;
    return true;
  }

  return tryInsertIntoEntity(target, item);
}

function sourceHasItem(state: GameState, x: number, y: number): boolean {
  const source = getEntityAt(state, x, y);
  if (!source) return false;
  if (source.type === 'transport_belt') return source.item !== null;
  if (source.type === 'burner_mining_drill') return source.outputBuffer !== null;
  if (source.type === 'stone_furnace') {
    return (source.output.iron_plate ?? 0) > 0 || (source.output.stone_brick ?? 0) > 0;
  }
  if (source.type === 'iron_chest') {
    return Object.values(source.inventory).some((count) => count > 0);
  }
  return false;
}

export function tickInserter(state: GameState, inserter: BurnerInserter): void {
  if (inserter.cooldown > 0) {
    state.noFuelAlertedEntityIds.delete(inserter.id);
    inserter.cooldown -= 1;
    return;
  }

  const ports = getEntityPorts(inserter);
  const sourcePos = ports.inputPorts[0] ?? getFrontPosition(inserter);
  const targetPos = ports.outputPorts[0] ?? getBackPosition(inserter);
  if (!sourceHasItem(state, sourcePos.x, sourcePos.y)) {
    state.noFuelAlertedEntityIds.delete(inserter.id);
    inserter.cooldown = INSERTER_COOLDOWN_TICKS;
    return;
  }

  if (!consumeBurnerFuelTick(inserter)) {
    if (!state.noFuelAlertedEntityIds.has(inserter.id)) {
      state.noFuelAlertedEntityIds.add(inserter.id);
      pushAlert(state, 'entity_no_fuel', 'Burner inserter has no fuel.', {
        entityId: inserter.id,
        pos: [inserter.x, inserter.y],
      });
    }
    return;
  }
  state.noFuelAlertedEntityIds.delete(inserter.id);

  const item = takeFromSource(state, sourcePos.x, sourcePos.y);
  if (!item) {
    inserter.cooldown = INSERTER_COOLDOWN_TICKS;
    return;
  }

  if (!putToTarget(state, targetPos.x, targetPos.y, item)) {
    const source = getEntityAt(state, sourcePos.x, sourcePos.y);
    if (source) {
      if (source.type === 'transport_belt' && source.item === null) source.item = item;
      if (source.type === 'burner_mining_drill' && source.outputBuffer === null) source.outputBuffer = item;
      if (source.type === 'stone_furnace') source.output[item] = (source.output[item] ?? 0) + 1;
      if (source.type === 'iron_chest') source.inventory[item] = (source.inventory[item] ?? 0) + 1;
    }
  } else {
    inserter.lastInsertTick = state.tick;
  }

  inserter.cooldown = INSERTER_COOLDOWN_TICKS;
}
