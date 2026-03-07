import {
  type BurnerMiningDrill,
  type BurnerInserter,
  type Entity,
  type GameState,
  type IronChest,
  type ItemType,
  type StoneFurnace,
  directionDelta,
  entitySize,
  inBounds,
  key,
  oppositeDirection,
} from '../types';
import { COAL_FUEL_TICKS } from './constants';

export function getEntityAt(state: GameState, x: number, y: number): Entity | null {
  return state.world.entities.get(key(x, y)) ?? null;
}

export function getFrontPosition(entity: Entity): { x: number; y: number } {
  const size = entitySize(entity.type);
  if (size.width === 1 && size.height === 1) {
    const d = directionDelta(entity.direction);
    return { x: entity.x + d.x, y: entity.y + d.y };
  }

  // 2x2 output mapping:
  // left  -> tile left of top-left
  // right -> tile right of bottom-right row (aligned with bottom-left reference)
  // up    -> tile above top-right
  // down  -> tile below bottom-left
  if (entity.direction === 'up') return { x: entity.x + 1, y: entity.y - 1 };
  if (entity.direction === 'right') return { x: entity.x + 2, y: entity.y + 1 };
  if (entity.direction === 'down') return { x: entity.x, y: entity.y + 2 };
  return { x: entity.x - 1, y: entity.y };
}

export function getBackPosition(entity: BurnerInserter): { x: number; y: number } {
  const d = directionDelta(oppositeDirection(entity.direction));
  return { x: entity.x + d.x, y: entity.y + d.y };
}

export function maybeRefuelBurner(entity: BurnerMiningDrill | BurnerInserter | StoneFurnace): boolean {
  if (entity.fuelRemaining > 0) {
    entity.fuelRemaining -= 1;
    return true;
  }

  if (entity.fuel > 0) {
    entity.fuel -= 1;
    entity.fuelRemaining = COAL_FUEL_TICKS - 1;
    return true;
  }

  return false;
}

function canFurnaceAcceptInput(item: ItemType): boolean {
  return item === 'iron_ore' || item === 'stone' || item === 'coal';
}

function tryInsertToFurnace(furnace: StoneFurnace, item: ItemType): boolean {
  if (!canFurnaceAcceptInput(item)) return false;

  if (item === 'coal') {
    furnace.fuel += 1;
    return true;
  }

  const count = furnace.input[item] ?? 0;
  furnace.input[item] = count + 1;
  return true;
}

function tryInsertToDrill(drill: BurnerMiningDrill, item: ItemType): boolean {
  if (item !== 'coal') return false;
  drill.fuel += 1;
  return true;
}

function tryInsertToChest(chest: IronChest, item: ItemType): boolean {
  chest.inventory[item] = (chest.inventory[item] ?? 0) + 1;
  return true;
}

export function tryInsertIntoEntity(target: Entity, item: ItemType): boolean {
  if (target.type === 'stone_furnace') return tryInsertToFurnace(target, item);
  if (target.type === 'burner_mining_drill') return tryInsertToDrill(target, item);
  if (target.type === 'iron_chest') return tryInsertToChest(target, item);
  return false;
}

const CHEST_ITEM_ORDER: ItemType[] = ['iron_plate', 'stone_brick', 'iron_ore', 'stone', 'coal'];

export function takeAnyFromChest(chest: IronChest): ItemType | null {
  for (const item of CHEST_ITEM_ORDER) {
    const count = chest.inventory[item] ?? 0;
    if (count <= 0) continue;
    chest.inventory[item] = count - 1;
    return item;
  }
  return null;
}

export function takeSpecificFromChest(chest: IronChest, item: ItemType, count: number): number {
  const available = chest.inventory[item] ?? 0;
  const extracted = Math.min(available, count);
  if (extracted > 0) {
    chest.inventory[item] = available - extracted;
  }
  return extracted;
}

export function drillMineItem(state: GameState, drill: BurnerMiningDrill): ItemType | null {
  if (!inBounds(drill.x, drill.y)) return null;
  const node = state.world.resources[drill.y][drill.x];
  if (!node || node.amount <= 0) return null;

  if (node.type === 'coal') return 'coal';
  if (node.type === 'stone') return 'stone';
  return 'iron_ore';
}

export function consumeResourceUnderDrill(state: GameState, drill: BurnerMiningDrill): boolean {
  const node = state.world.resources[drill.y][drill.x];
  if (!node || node.amount <= 0) return false;
  node.amount -= 1;
  if (node.amount <= 0) {
    state.world.resources[drill.y][drill.x] = null;
  }
  return true;
}
