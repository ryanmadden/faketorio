import {
  type GameState,
  type ItemType,
  type PlaceableItemType,
  type Player,
  type ResourceType,
  WORLD_SIZE,
} from "./types";

function makeGrid<T>(value: T): T[][] {
  return Array.from({ length: WORLD_SIZE }, () =>
    Array.from({ length: WORLD_SIZE }, () => value)
  );
}

function addWaterPool(
  tiles: GameState["world"]["tiles"],
  cx: number,
  cy: number,
  radius: number
): void {
  for (let y = cy - radius; y <= cy + radius; y += 1) {
    for (let x = cx - radius; x <= cx + radius; x += 1) {
      if (x < 0 || y < 0 || x >= WORLD_SIZE || y >= WORLD_SIZE) continue;
      const dx = x - cx;
      const dy = y - cy;
      if (dx * dx + dy * dy <= radius * radius) {
        tiles[y][x] = "water";
      }
    }
  }
}

function addResourcePatch(
  resources: GameState["world"]["resources"],
  cx: number,
  cy: number,
  radius: number,
  type: ResourceType,
  amountPerTile: number
): void {
  for (let y = cy - radius; y <= cy + radius; y += 1) {
    for (let x = cx - radius; x <= cx + radius; x += 1) {
      if (x < 0 || y < 0 || x >= WORLD_SIZE || y >= WORLD_SIZE) continue;
      const dx = x - cx;
      const dy = y - cy;
      if (dx * dx + dy * dy <= radius * radius) {
        resources[y][x] = { type, amount: amountPerTile };
      }
    }
  }
}

function baseInventory(): Record<ItemType | PlaceableItemType, number> {
  return {
    coal: 100,
    stone: 0,
    iron_ore: 0,
    iron_plate: 0,
    stone_brick: 0,
    stone_furnace: 20,
    burner_mining_drill: 20,
    transport_belt: 200,
    burner_inserter: 20,
    iron_chest: 1,
  };
}

export function createInitialPlayer(): Player {
  return {
    x: 5,
    y: 5,
    walkPath: [],
    inventory: baseInventory(),
  };
}

export function createInitialState(): GameState {
  const tiles = makeGrid<"dirt" | "water">("dirt");
  const resources = makeGrid<null | { type: ResourceType; amount: number }>(
    null
  );

  addWaterPool(tiles, 10, 10, 4);
  addWaterPool(tiles, 34, 12, 3);
  addWaterPool(tiles, 39, 38, 4);
  addWaterPool(tiles, 16, 40, 3);

  addResourcePatch(resources, 12, 26, 5, "coal", 300);
  addResourcePatch(resources, 35, 16, 5, "stone", 300);
  addResourcePatch(resources, 31, 35, 6, "iron", 350);

  return {
    tick: 0,
    running: false,
    player: createInitialPlayer(),
    productionTotals: {
      coal: 0,
      stone: 0,
      iron_ore: 0,
      iron_plate: 0,
      stone_brick: 0,
    },
    productionRecent: {
      coal: [],
      stone: [],
      iron_ore: [],
      iron_plate: [],
      stone_brick: [],
    },
    playerCommands: [],
    activePlayerCommand: null,
    lastPlayerCommandError: null,
    alerts: [],
    noFuelAlertedEntityIds: new Set<number>(),
    outputBlockedEntityIds: new Set<number>(),
    world: {
      tiles,
      resources,
      entities: new Map(),
      nextEntityId: 1,
    },
  };
}
