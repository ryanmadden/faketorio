import {
  type BurnerMiningDrill,
  type BurnerInserter,
  type Entity,
  type GameState,
  type IronChest,
  type ItemType,
  type StoneFurnace,
  directionDelta,
  inBounds,
  key,
  occupiedTiles,
  oppositeDirection,
} from '../types';
import { getEntityPorts } from '../ports';
import { COAL_FUEL_TICKS } from './constants';

export function getEntityAt(state: GameState, x: number, y: number): Entity | null {
  return state.world.entities.get(key(x, y)) ?? null;
}

export function getFrontPosition(entity: Entity): { x: number; y: number } {
  const geometry = getEntityPorts(entity);
  if (geometry.outputPorts.length > 0) {
    return geometry.outputPorts[0];
  }
  const d = directionDelta(entity.direction);
  return { x: entity.x + d.x, y: entity.y + d.y };
}

export function getBackPosition(entity: BurnerInserter): { x: number; y: number } {
  const d = directionDelta(oppositeDirection(entity.direction));
  return { x: entity.x + d.x, y: entity.y + d.y };
}

export function consumeBurnerFuelTick(entity: BurnerMiningDrill | BurnerInserter | StoneFurnace): boolean {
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

export function drillMineItem(state: GameState, drill: BurnerMiningDrill): { x: number; y: number; item: ItemType } | null {
  const footprint = occupiedTiles('burner_mining_drill', drill.x, drill.y);
  for (const tile of footprint) {
    if (!inBounds(tile.x, tile.y)) continue;
    const node = state.world.resources[tile.y][tile.x];
    if (!node || node.amount <= 0) continue;
    if (node.type === 'coal') return { x: tile.x, y: tile.y, item: 'coal' };
    if (node.type === 'stone') return { x: tile.x, y: tile.y, item: 'stone' };
    return { x: tile.x, y: tile.y, item: 'iron_ore' };
  }
  return null;
}

export function consumeResourceUnderDrill(state: GameState, x: number, y: number): boolean {
  if (!inBounds(x, y)) return false;
  const node = state.world.resources[y][x];
  if (!node || node.amount <= 0) return false;
  node.amount -= 1;
  if (node.amount <= 0) {
    state.world.resources[y][x] = null;
  }
  return true;
}
