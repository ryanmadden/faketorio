export const WORLD_SIZE = 50;

export type TileType = 'dirt' | 'water';
export type ResourceType = 'coal' | 'stone' | 'iron';

export type EntityType =
  | 'stone_furnace'
  | 'burner_mining_drill'
  | 'transport_belt'
  | 'burner_inserter'
  | 'iron_chest';

export type ItemType =
  | 'coal'
  | 'stone'
  | 'iron_ore'
  | 'iron_plate'
  | 'stone_brick';

export type PlaceableItemType = EntityType;

export type Direction = 'up' | 'right' | 'down' | 'left';

export interface Position {
  x: number;
  y: number;
}

export interface Player {
  x: number;
  y: number;
  walkPath: Position[];
  inventory: Record<ItemType | PlaceableItemType, number>;
}

export interface ResourceNode {
  type: ResourceType;
  amount: number;
}

interface EntityBase {
  id: number;
  type: EntityType;
  x: number;
  y: number;
  direction: Direction;
}

export interface StoneFurnace extends EntityBase {
  type: 'stone_furnace';
  fuel: number;
  fuelRemaining: number;
  input: Partial<Record<ItemType, number>>;
  output: Partial<Record<ItemType, number>>;
  activeRecipe: 'iron_plate' | 'stone_brick' | null;
  progress: number;
}

export interface BurnerMiningDrill extends EntityBase {
  type: 'burner_mining_drill';
  fuel: number;
  fuelRemaining: number;
  progress: number;
  outputBuffer: ItemType | null;
}

export interface TransportBelt extends EntityBase {
  type: 'transport_belt';
  item: ItemType | null;
}

export interface BurnerInserter extends EntityBase {
  type: 'burner_inserter';
  fuel: number;
  fuelRemaining: number;
  cooldown: number;
  lastInsertTick: number | null;
}

export interface IronChest extends EntityBase {
  type: 'iron_chest';
  inventory: Partial<Record<ItemType, number>>;
}

export type Entity =
  | StoneFurnace
  | BurnerMiningDrill
  | TransportBelt
  | BurnerInserter
  | IronChest;

export interface World {
  tiles: TileType[][];
  resources: (ResourceNode | null)[][];
  entities: Map<string, Entity>;
  nextEntityId: number;
}

export interface GameState {
  tick: number;
  world: World;
  player: Player;
  running: boolean;
  productionTotals: Record<ItemType, number>;
  productionRecent: Record<ItemType, number[]>;
  playerCommands: PlayerCommand[];
  activePlayerCommand: ActivePlayerCommand | null;
  lastPlayerCommandError: string | null;
  alerts: Alert[];
  noFuelAlertedEntityIds: Set<number>;
  outputBlockedEntityIds: Set<number>;
}

export type PlayerCommand =
  | {
      type: 'move';
      x: number;
      y: number;
    }
  | {
      type: 'place';
      entityType: EntityType;
      x: number;
      y: number;
      direction: Direction;
    }
  | {
      type: 'mine';
      x: number;
      y: number;
    };

export type ActivePlayerCommand =
  | {
      type: 'move';
      x: number;
      y: number;
    }
  | {
      type: 'place';
      entityType: EntityType;
      x: number;
      y: number;
      direction: Direction;
      standX: number;
      standY: number;
    }
  | {
      type: 'mine';
      x: number;
      y: number;
      standX: number;
      standY: number;
      ticksRemaining: number;
    };

export type AlertKind =
  | 'entity_no_fuel'
  | 'output_blocked'
  | 'resource_depleted'
  | 'cannot_path'
  | 'placement_failed';

export interface Alert {
  tick: number;
  kind: AlertKind;
  entityId?: number;
  pos?: [number, number];
  message: string;
}

export interface ApiResult<T = void> {
  ok: boolean;
  error?: string;
  value?: T;
}

export const DIRECTIONS: Direction[] = ['up', 'right', 'down', 'left'];

export function key(x: number, y: number): string {
  return `${x},${y}`;
}

export function inBounds(x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < WORLD_SIZE && y < WORLD_SIZE;
}

export function directionDelta(direction: Direction): Position {
  if (direction === 'up') return { x: 0, y: 1 };
  if (direction === 'right') return { x: 1, y: 0 };
  if (direction === 'down') return { x: 0, y: -1 };
  return { x: -1, y: 0 };
}

export function oppositeDirection(direction: Direction): Direction {
  if (direction === 'up') return 'down';
  if (direction === 'right') return 'left';
  if (direction === 'down') return 'up';
  return 'right';
}

export function entitySize(type: EntityType): { width: number; height: number } {
  if (type === 'burner_mining_drill' || type === 'stone_furnace') {
    return { width: 2, height: 2 };
  }
  return { width: 1, height: 1 };
}

export function occupiedTiles(type: EntityType, x: number, y: number): Position[] {
  const { width, height } = entitySize(type);
  const tiles: Position[] = [];
  for (let oy = 0; oy < height; oy += 1) {
    for (let ox = 0; ox < width; ox += 1) {
      tiles.push({ x: x + ox, y: y + oy });
    }
  }
  return tiles;
}
