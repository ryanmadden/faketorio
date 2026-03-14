import type {
  ApiResult,
  Alert,
  Direction,
  Entity,
  EntityType,
  GameState,
  ItemType,
  PlaceableItemType,
  Player,
  ResourceNode,
  ResourceType,
} from "../types";
import { inBounds, key, occupiedTiles } from "../types";
import {
  getFrontPosition,
  takeSpecificFromChest,
} from "../sim/helpers";
import { getAlertsSince } from "../sim/alerts";
import { TICKS_PER_SECOND } from "../sim/constants";
import {
  defaultPortRulesText,
  getEntityPortGeometry,
  getEntityPorts as getPortsForEntity,
} from "../ports";

function hasItem(
  player: Player,
  item: ItemType | PlaceableItemType,
  count: number
): boolean {
  return (player.inventory[item] ?? 0) >= count;
}

function removeItem(
  player: Player,
  item: ItemType | PlaceableItemType,
  count: number
): void {
  player.inventory[item] = (player.inventory[item] ?? 0) - count;
}

function addItem(
  player: Player,
  item: ItemType | PlaceableItemType,
  count: number
): void {
  player.inventory[item] = (player.inventory[item] ?? 0) + count;
}

function uniqueEntities(state: GameState): Entity[] {
  const seen = new Set<number>();
  const out: Entity[] = [];
  for (const entity of state.world.entities.values()) {
    if (seen.has(entity.id)) continue;
    seen.add(entity.id);
    out.push(entity);
  }
  return out;
}

function snapshotEntityStatus(entity: Entity): RunActionsEntityStatus {
  if (entity.type === "transport_belt") {
    return { type: "transport_belt", item: entity.item };
  }
  if (entity.type === "burner_mining_drill") {
    return {
      type: "burner_mining_drill",
      fuel: entity.fuel,
      fuelRemaining: entity.fuelRemaining,
      progress: entity.progress,
      outputBuffer: entity.outputBuffer,
    };
  }
  if (entity.type === "stone_furnace") {
    return {
      type: "stone_furnace",
      fuel: entity.fuel,
      fuelRemaining: entity.fuelRemaining,
      progress: entity.progress,
      activeRecipe: entity.activeRecipe,
      input: structuredClone(entity.input),
      output: structuredClone(entity.output),
    };
  }
  if (entity.type === "burner_inserter") {
    return {
      type: "burner_inserter",
      fuel: entity.fuel,
      fuelRemaining: entity.fuelRemaining,
      cooldown: entity.cooldown,
      lastInsertTick: entity.lastInsertTick,
    };
  }
  return { type: "iron_chest", inventory: structuredClone(entity.inventory) };
}

function snapshotEntities(state: GameState): RunActionsEntitySnapshot[] {
  return uniqueEntities(state).map((entity) => ({
    id: entity.id,
    type: entity.type,
    x: entity.x,
    y: entity.y,
    direction: entity.direction,
    status: snapshotEntityStatus(entity),
  }));
}

function buildWorldSnapshot(state: GameState): RunActionsWorldSnapshot {
  return {
    tick: state.tick,
    player: { x: state.player.x, y: state.player.y },
    inventory: structuredClone(state.player.inventory),
    entities: snapshotEntities(state),
  };
}

const CLUSTER_DELTAS = [
  { dx: 1, dy: 0 },
  { dx: -1, dy: 0 },
  { dx: 0, dy: 1 },
  { dx: 0, dy: -1 },
];

function parseCoordinateKey(tileKey: string) {
  const [xStr, yStr] = tileKey.split(',');
  return { x: Number(xStr), y: Number(yStr) };
}

function buildWaterClusters(
  waterTiles: Set<string>
): Array<{ tiles: number; center: { x: number; y: number } }> {
  const clusters: Array<{ tiles: number; center: { x: number; y: number } }> = [];
  const visited = new Set<string>();

  for (const startKey of waterTiles) {
    if (visited.has(startKey)) continue;
    let sumX = 0;
    let sumY = 0;
    let count = 0;
    const stack = [startKey];
    visited.add(startKey);

    while (stack.length > 0) {
      const currentKey = stack.pop()!;
      const { x, y } = parseCoordinateKey(currentKey);
      sumX += x;
      sumY += y;
      count += 1;

      for (const delta of CLUSTER_DELTAS) {
        const neighborKey = `${x + delta.dx},${y + delta.dy}`;
        if (!waterTiles.has(neighborKey) || visited.has(neighborKey)) continue;
        visited.add(neighborKey);
        stack.push(neighborKey);
      }
    }

    clusters.push({
      tiles: count,
      center: { x: sumX / count, y: sumY / count },
    });
  }

  return clusters;
}

function buildResourceClusters(
  resourceTiles: Map<string, ResourceNode>
): Array<{
  type: ResourceType;
  tiles: number;
  center: { x: number; y: number };
  amountPerTile: number;
 }> {
  const clusters: Array<{
    type: ResourceType;
    tiles: number;
    center: { x: number; y: number };
    amountPerTile: number;
  }> = [];
  const visited = new Set<string>();

  for (const [startKey, startNode] of resourceTiles) {
    if (visited.has(startKey)) continue;
    const type = startNode.type;
    let sumX = 0;
    let sumY = 0;
    let count = 0;
    let totalAmount = 0;
    const stack = [startKey];
    visited.add(startKey);

    while (stack.length > 0) {
      const currentKey = stack.pop()!;
      const node = resourceTiles.get(currentKey);
      if (!node || node.type !== type) continue;
      const { x, y } = parseCoordinateKey(currentKey);
      sumX += x;
      sumY += y;
      count += 1;
      totalAmount += node.amount;

      for (const delta of CLUSTER_DELTAS) {
        const neighborKey = `${x + delta.dx},${y + delta.dy}`;
        if (visited.has(neighborKey)) continue;
        const neighbor = resourceTiles.get(neighborKey);
        if (!neighbor || neighbor.type !== type) continue;
        visited.add(neighborKey);
        stack.push(neighborKey);
      }
    }

    if (count === 0) continue;
    clusters.push({
      type,
      tiles: count,
      center: { x: sumX / count, y: sumY / count },
      amountPerTile: totalAmount / count,
    });
  }

  return clusters;
}

export interface PlayerApi {
  movePlayerTo: (x: number, y: number) => ApiResult;
  mineResource: (x: number, y: number) => ApiResult;
  rotateEntity: (x: number, y: number, direction: Direction) => ApiResult;
  placeEntity: (
    type: EntityType,
    x: number,
    y: number,
    direction: Direction
  ) => ApiResult<{
    queued: true;
    entity: {
      type: EntityType;
      x: number;
      y: number;
      direction: Direction;
      footprint: { x: number; y: number }[];
      inputPorts: { x: number; y: number }[];
      outputPorts: { x: number; y: number }[];
    };
  }>;
  removeEntity: (x: number, y: number) => ApiResult;
  insertItem: (
    x: number,
    y: number,
    item: ItemType,
    count: number
  ) => ApiResult;
  extractItem: (
    x: number,
    y: number,
    item: ItemType,
    count: number
  ) => ApiResult<number>;
  step: (ticks: number) => ApiResult<{ tick: number }>;
  runActions: (
    actions: PlayerAction[],
    options?: { maxTicks?: number; stopOnError?: boolean }
  ) => ApiResult<{
    tickStart: number;
    tickEnd: number;
    actionResults: ApiResult<unknown>[];
    actionOutcomes: RunActionsOutcome[];
    stoppedReason: "all_done" | "failed" | "max_ticks";
    lastError?: string;
    world: RunActionsWorldSnapshot;
  }>;
  getAlerts: (sinceTick: number) => ApiResult<{ alerts: Alert[] }>;
  inspectEntity: (x: number, y: number) => ApiResult<unknown>;
  describeArea: (
    x: number,
    y: number,
    w: number,
    h: number
  ) => ApiResult<unknown>;
  getAreaTiles: (
    x: number,
    y: number,
    w: number,
    h: number
  ) => ApiResult<unknown>;
  getEntityPorts: (filter?: {
    area?: { x: number; y: number; w: number; h: number };
    types?: EntityType[];
  }) => ApiResult<unknown>;
  getPortRules: () => ApiResult<{ lines: string[] }>;
  getEntityGraph: (filter?: {
    area?: { x: number; y: number; w: number; h: number };
    types?: EntityType[];
  }) => ApiResult<unknown>;
  getStatus: () => ApiResult<unknown>;
  getGameState: () => unknown;
}

export type PlayerAction =
  | { op: "movePlayerTo"; x: number; y: number }
  | { op: "mineResource"; x: number; y: number }
  | { op: "rotateEntity"; x: number; y: number; direction: Direction }
  | {
      op: "placeEntity";
      type: EntityType;
      x: number;
      y: number;
      direction: Direction;
    }
  | { op: "removeEntity"; x: number; y: number }
  | { op: "insertItem"; x: number; y: number; item: ItemType; count: number }
  | { op: "extractItem"; x: number; y: number; item: ItemType; count: number };

export type RunActionsEntityStatus =
  | { type: "transport_belt"; item: ItemType | null }
  | {
      type: "burner_mining_drill";
      fuel: number;
      fuelRemaining: number;
      progress: number;
      outputBuffer: ItemType | null;
    }
  | {
      type: "stone_furnace";
      fuel: number;
      fuelRemaining: number;
      progress: number;
      activeRecipe: "iron_plate" | "stone_brick" | null;
      input: Partial<Record<ItemType, number>>;
      output: Partial<Record<ItemType, number>>;
    }
  | {
      type: "burner_inserter";
      fuel: number;
      fuelRemaining: number;
      cooldown: number;
      lastInsertTick: number | null;
    }
  | { type: "iron_chest"; inventory: Partial<Record<ItemType, number>> };

export interface RunActionsEntitySnapshot {
  id: number;
  type: EntityType;
  x: number;
  y: number;
  direction: Direction;
  status: RunActionsEntityStatus;
}

export interface RunActionsWorldSnapshot {
  tick: number;
  player: { x: number; y: number };
  inventory: Partial<Record<ItemType, number>>;
  entities: RunActionsEntitySnapshot[];
}

export type RunActionsEffect =
  | { kind: "queued"; op: "movePlayerTo" | "mineResource" }
  | {
      kind: "placed";
      queued: true;
      entity: {
        type: EntityType;
        x: number;
        y: number;
        direction: Direction;
        footprint: { x: number; y: number }[];
        inputPorts: { x: number; y: number }[];
        outputPorts: { x: number; y: number }[];
      };
    }
  | {
      kind: "removed";
      entity: { id: number; type: EntityType; x: number; y: number; direction: Direction };
    }
  | {
      kind: "inserted";
      item: ItemType;
      count: number;
      target: { id: number; type: EntityType; x: number; y: number };
    }
  | {
      kind: "extracted";
      item: ItemType;
      count: number;
      source: { id: number; type: EntityType; x: number; y: number };
    }
  | {
      kind: "rotated";
      entity: { id: number; x: number; y: number; direction: Direction };
    };

export interface RunActionsOutcome {
  action: PlayerAction;
  ok: boolean;
  error?: string;
  effect?: RunActionsEffect;
}

function areaContains(
  area: { x: number; y: number; w: number; h: number },
  x: number,
  y: number
): boolean {
  return (
    x >= area.x && y >= area.y && x < area.x + area.w && y < area.y + area.h
  );
}

export function createPlayerApi(state: GameState): PlayerApi {
  return {
    movePlayerTo(x, y) {
      if (!inBounds(x, y)) return { ok: false, error: "Out of bounds." };
      state.playerCommands.push({ type: "move", x, y });
      return { ok: true };
    },

    mineResource(x, y) {
      if (!inBounds(x, y)) return { ok: false, error: "Out of bounds." };
      const node = state.world.resources[y][x];
      if (!node || node.amount <= 0)
        return { ok: false, error: "No resource at target tile." };
      state.playerCommands.push({ type: "mine", x, y });
      return { ok: true };
    },

    rotateEntity(x, y, direction) {
      if (!inBounds(x, y)) return { ok: false, error: "Out of bounds." };
      const entity = state.world.entities.get(key(x, y));
      if (!entity) return { ok: false, error: "No entity at tile." };
      entity.direction = direction;
      return { ok: true };
    },

    placeEntity(type, x, y, direction) {
      if (!hasItem(state.player, type, 1))
        return { ok: false, error: `Missing inventory item: ${type}.` };
      const tiles = occupiedTiles(type, x, y);
      let hasResourceForDrill = false;
      for (const tile of tiles) {
        if (!inBounds(tile.x, tile.y))
          return { ok: false, error: "Out of bounds." };
        if (state.world.tiles[tile.y][tile.x] === "water") {
          return {
            ok: false,
            error: `Cannot place on water at (${tile.x},${tile.y}).`,
          };
        }
        if (state.world.entities.has(key(tile.x, tile.y))) {
          return {
            ok: false,
            error: `Tile occupied at (${tile.x},${tile.y}).`,
          };
        }
        if (type === "burner_mining_drill") {
          const node = state.world.resources[tile.y][tile.x];
          if (node && node.amount > 0) {
            hasResourceForDrill = true;
          }
        }
      }
      if (type === "burner_mining_drill" && !hasResourceForDrill) {
        return { ok: false, error: "Drills can only be built on resources." };
      }
      state.playerCommands.push({
        type: "place",
        entityType: type,
        x,
        y,
        direction,
      });
      const geometry = getEntityPortGeometry(type, x, y, direction);
      return {
        ok: true,
        value: {
          queued: true,
          entity: {
            type,
            x,
            y,
            direction,
            footprint: geometry.footprintTiles,
            inputPorts: geometry.inputPorts,
            outputPorts: geometry.outputPorts,
          },
        },
      };
    },

    removeEntity(x, y) {
      const k = key(x, y);
      const entity = state.world.entities.get(k);
      if (!entity) return { ok: false, error: "No entity at tile." };

      const tiles = occupiedTiles(entity.type, entity.x, entity.y);
      for (const tile of tiles) {
        state.world.entities.delete(key(tile.x, tile.y));
      }
      addItem(state.player, entity.type, 1);

      if (entity.type === "transport_belt" && entity.item) {
        addItem(state.player, entity.item, 1);
      }
      if (entity.type === "burner_mining_drill") {
        if (entity.fuel > 0) addItem(state.player, "coal", entity.fuel);
        if (entity.outputBuffer) addItem(state.player, entity.outputBuffer, 1);
      }
      if (entity.type === "burner_inserter" && entity.fuel > 0) {
        addItem(state.player, "coal", entity.fuel);
      }
      if (entity.type === "stone_furnace") {
        if (entity.fuel > 0) addItem(state.player, "coal", entity.fuel);
        for (const [item, count] of Object.entries(entity.input)) {
          if (count && count > 0)
            addItem(state.player, item as ItemType, count);
        }
        for (const [item, count] of Object.entries(entity.output)) {
          if (count && count > 0)
            addItem(state.player, item as ItemType, count);
        }
      }
      if (entity.type === "iron_chest") {
        for (const [item, count] of Object.entries(entity.inventory)) {
          if (count && count > 0)
            addItem(state.player, item as ItemType, count);
        }
      }

      return { ok: true };
    },

    insertItem(x, y, item, count) {
      if (count <= 0) return { ok: false, error: "Count must be positive." };
      if (!hasItem(state.player, item, count))
        return { ok: false, error: `No ${item} in inventory.` };

      const entity = state.world.entities.get(key(x, y));
      if (!entity) return { ok: false, error: "No entity at tile." };

      let inserted = 0;
      if (entity.type === "transport_belt") {
        if (count > 1)
          return { ok: false, error: "Belts accept one item at a time." };
        if (entity.item !== null)
          return { ok: false, error: "Belt tile is occupied." };
        entity.item = item;
        inserted = 1;
      }

      if (entity.type === "burner_mining_drill") {
        if (item !== "coal")
          return { ok: false, error: "Drill accepts only coal directly." };
        entity.fuel += count;
        inserted = count;
      }

      if (entity.type === "burner_inserter") {
        if (item !== "coal")
          return { ok: false, error: "Inserter accepts only coal directly." };
        entity.fuel += count;
        inserted = count;
      }

      if (entity.type === "stone_furnace") {
        if (item === "coal") {
          entity.fuel += count;
          inserted = count;
        } else if (item === "iron_ore" || item === "stone") {
          entity.input[item] = (entity.input[item] ?? 0) + count;
          inserted = count;
        } else {
          return {
            ok: false,
            error: "Furnace only accepts coal, iron_ore, or stone.",
          };
        }
      }

      if (entity.type === "iron_chest") {
        entity.inventory[item] = (entity.inventory[item] ?? 0) + count;
        inserted = count;
      }

      if (inserted === 0) {
        return { ok: false, error: "Item could not be inserted." };
      }

      removeItem(state.player, item, inserted);
      return { ok: true };
    },

    extractItem(x, y, item, count) {
      if (count <= 0) return { ok: false, error: "Count must be positive." };

      const entity = state.world.entities.get(key(x, y));
      if (!entity) return { ok: false, error: "No entity at tile." };

      let extracted = 0;
      if (entity.type === "transport_belt") {
        if (entity.item === item && count >= 1) {
          entity.item = null;
          extracted = 1;
        }
      }

      if (entity.type === "burner_mining_drill") {
        if (entity.outputBuffer === item && count >= 1) {
          entity.outputBuffer = null;
          extracted = 1;
        }
      }

      if (entity.type === "stone_furnace") {
        const available = entity.output[item] ?? 0;
        extracted = Math.min(available, count);
        if (extracted > 0) {
          entity.output[item] = available - extracted;
        }
      }
      if (entity.type === "iron_chest") {
        extracted = takeSpecificFromChest(entity, item, count);
      }

      if (extracted === 0)
        return { ok: false, error: "No matching item to extract." };
      addItem(state.player, item, extracted);
      return { ok: true, value: extracted };
    },

    step(ticks) {
      if (ticks <= 0) return { ok: false, error: "ticks must be positive." };
      const n = Math.floor(ticks);
      for (let i = 0; i < n; i += 1) {
        tick(state);
      }
      return { ok: true, value: { tick: state.tick } };
    },

    runActions(actions, options) {
      const stopOnError = options?.stopOnError ?? true;
      const tickStart = state.tick;
      const actionResults: ApiResult<unknown>[] = [];
      const actionOutcomes: RunActionsOutcome[] = [];

      for (const action of actions) {
        let effect: RunActionsEffect | undefined;
        let preEntity: Entity | null = null;
        let result: ApiResult<unknown>;
        if (action.op === "movePlayerTo") {
          result = this.movePlayerTo(action.x, action.y);
          if (result.ok) effect = { kind: "queued", op: "movePlayerTo" };
        } else if (action.op === "mineResource") {
          result = this.mineResource(action.x, action.y);
          if (result.ok) effect = { kind: "queued", op: "mineResource" };
        } else if (action.op === "rotateEntity") {
          result = this.rotateEntity(action.x, action.y, action.direction);
          if (result.ok) {
            const rotated = state.world.entities.get(key(action.x, action.y));
            if (rotated) {
              effect = {
                kind: "rotated",
                entity: {
                  id: rotated.id,
                  x: rotated.x,
                  y: rotated.y,
                  direction: rotated.direction,
                },
              };
            }
          }
        } else if (action.op === "placeEntity") {
          result = this.placeEntity(
            action.type,
            action.x,
            action.y,
            action.direction
          );
          if (result.ok) {
            const value = result.value as
              | {
                  queued: true;
                  entity: {
                    type: EntityType;
                    x: number;
                    y: number;
                    direction: Direction;
                    footprint: { x: number; y: number }[];
                    inputPorts: { x: number; y: number }[];
                    outputPorts: { x: number; y: number }[];
                  };
                }
              | undefined;
            if (value?.entity) {
              effect = { kind: "placed", queued: true, entity: value.entity };
            }
          }
        } else if (action.op === "removeEntity") {
          preEntity = state.world.entities.get(key(action.x, action.y)) ?? null;
          result = this.removeEntity(action.x, action.y);
          if (result.ok && preEntity) {
            effect = {
              kind: "removed",
              entity: {
                id: preEntity.id,
                type: preEntity.type,
                x: preEntity.x,
                y: preEntity.y,
                direction: preEntity.direction,
              },
            };
          }
        } else if (action.op === "insertItem") {
          preEntity = state.world.entities.get(key(action.x, action.y)) ?? null;
          result = this.insertItem(
            action.x,
            action.y,
            action.item,
            action.count
          );
          if (result.ok && preEntity) {
            const insertedCount =
              preEntity.type === "transport_belt" ? 1 : action.count;
            effect = {
              kind: "inserted",
              item: action.item,
              count: insertedCount,
              target: {
                id: preEntity.id,
                type: preEntity.type,
                x: preEntity.x,
                y: preEntity.y,
              },
            };
          }
        } else {
          preEntity = state.world.entities.get(key(action.x, action.y)) ?? null;
          result = this.extractItem(
            action.x,
            action.y,
            action.item,
            action.count
          );
          if (result.ok && preEntity) {
            const extractedCount =
              typeof result.value === "number" ? result.value : action.count;
            effect = {
              kind: "extracted",
              item: action.item,
              count: extractedCount,
              source: {
                id: preEntity.id,
                type: preEntity.type,
                x: preEntity.x,
                y: preEntity.y,
              },
            };
          }
        }

        actionResults.push(result);
        actionOutcomes.push({
          action,
          ok: result.ok,
          error: result.ok ? undefined : result.error ?? "action failed",
          effect,
        });
        if (!result.ok && stopOnError) {
          return {
            ok: false,
            error: result.error ?? "action failed",
            value: {
              tickStart,
              tickEnd: state.tick,
              actionResults,
              actionOutcomes,
              stoppedReason: "failed",
              lastError: result.error,
              world: buildWorldSnapshot(state),
            },
          };
        }
      }

      return {
        ok: true,
        value: {
          tickStart,
          tickEnd: state.tick,
          actionResults,
          actionOutcomes,
          stoppedReason: "all_done",
          lastError: state.lastPlayerCommandError ?? undefined,
          world: buildWorldSnapshot(state),
        },
      };
    },

    getAlerts(sinceTick) {
      return { ok: true, value: { alerts: getAlertsSince(state, sinceTick) } };
    },

    inspectEntity(x, y) {
      if (!inBounds(x, y)) return { ok: false, error: "Out of bounds." };
      const entity = state.world.entities.get(key(x, y));
      if (!entity) return { ok: false, error: "No entity at tile." };
      return {
        ok: true,
        value: {
          tick: state.tick,
          entity: structuredClone(entity),
          ports: getPortsForEntity(entity),
        },
      };
    },

    describeArea(x, y, w, h) {
      const area = { x, y, w, h };
      if (w <= 0 || h <= 0)
        return { ok: false, error: "w and h must be positive." };

      const counts: Record<string, number> = {};
      const seen = new Set<number>();

      for (let yy = y; yy < y + h; yy += 1) {
        for (let xx = x; xx < x + w; xx += 1) {
          if (!inBounds(xx, yy)) continue;
          counts[state.world.tiles[yy][xx]] =
            (counts[state.world.tiles[yy][xx]] ?? 0) + 1;
          const resource = state.world.resources[yy][xx];
          if (resource) {
            counts[resource.type] = (counts[resource.type] ?? 0) + 1;
          }
          const e = state.world.entities.get(key(xx, yy));
          if (e) {
            if (seen.has(e.id)) continue;
            seen.add(e.id);
            counts[e.type] = (counts[e.type] ?? 0) + 1;
          }
        }
      }

      return { ok: true, value: { tick: state.tick, area, counts } };
    },

    getAreaTiles(x, y, w, h) {
      const area = { x, y, w, h };
      if (w <= 0 || h <= 0)
        return { ok: false, error: "w and h must be positive." };

      const waterTiles = new Set<string>();
      const occupied: Array<{
        x: number;
        y: number;
        entityId: number;
        entityType: EntityType;
      }> = [];
      const resourceTiles = new Map<string, ResourceNode>();

      for (let yy = y; yy < y + h; yy += 1) {
        for (let xx = x; xx < x + w; xx += 1) {
          if (!inBounds(xx, yy)) continue;
          if (state.world.tiles[yy][xx] === "water") {
            waterTiles.add(key(xx, yy));
          }
          const resource = state.world.resources[yy][xx];
          if (resource) {
            resourceTiles.set(key(xx, yy), {
              type: resource.type,
              amount: resource.amount,
            });
          }
          const entity = state.world.entities.get(key(xx, yy));
          if (entity) {
            occupied.push({
              x: xx,
              y: yy,
              entityId: entity.id,
              entityType: entity.type,
            });
          }
        }
      }

      const waterAreas = buildWaterClusters(waterTiles);
      const resourceAreas = buildResourceClusters(resourceTiles);

      return {
        ok: true,
        value: { tick: state.tick, area, waterAreas, resourceAreas, occupied },
      };
    },

    getEntityPorts(filter) {
      const entities = uniqueEntities(state);
      const rows: Array<{
        id: number;
        type: EntityType;
        x: number;
        y: number;
        dir: Direction;
        ports: unknown;
      }> = [];
      for (const entity of entities) {
        if (filter?.types && !filter.types.includes(entity.type)) continue;
        if (filter?.area && !areaContains(filter.area, entity.x, entity.y))
          continue;
        rows.push({
          id: entity.id,
          type: entity.type,
          x: entity.x,
          y: entity.y,
          dir: entity.direction,
          ports: getPortsForEntity(entity),
        });
      }
      return { ok: true, value: { tick: state.tick, entities: rows } };
    },

    getPortRules() {
      return { ok: true, value: { lines: defaultPortRulesText() } };
    },

    getEntityGraph(filter) {
      const nodes: Array<{
        id: number;
        type: EntityType;
        pos: [number, number];
        dir: Direction;
      }> = [];
      const edges: Array<{
        from: number;
        to: number;
        kind: "outputs_to" | "inserts_into" | "feeds";
      }> = [];
      const byId = new Map<number, Entity>();
      for (const entity of uniqueEntities(state)) {
        if (filter?.types && !filter.types.includes(entity.type)) continue;
        if (filter?.area && !areaContains(filter.area, entity.x, entity.y))
          continue;
        byId.set(entity.id, entity);
        nodes.push({
          id: entity.id,
          type: entity.type,
          pos: [entity.x, entity.y],
          dir: entity.direction,
        });
      }

      for (const entity of byId.values()) {
        const front = getFrontPosition(entity);
        const target = state.world.entities.get(key(front.x, front.y));
        if (
          entity.type === "transport_belt" ||
          entity.type === "burner_mining_drill"
        ) {
          if (target && byId.has(target.id)) {
            edges.push({ from: entity.id, to: target.id, kind: "outputs_to" });
          }
        }
        if (entity.type === "burner_inserter") {
          const ports = getPortsForEntity(entity);
          const sourcePos = ports.inputPorts[0] ?? front;
          const targetPos = ports.outputPorts[0] ?? front;
          const source = state.world.entities.get(key(sourcePos.x, sourcePos.y));
          const inserterTarget = state.world.entities.get(
            key(targetPos.x, targetPos.y)
          );
          if (inserterTarget && byId.has(inserterTarget.id)) {
            edges.push({
              from: entity.id,
              to: inserterTarget.id,
              kind: "inserts_into",
            });
          }
          if (
            source &&
            inserterTarget &&
            byId.has(source.id) &&
            byId.has(inserterTarget.id)
          ) {
            edges.push({
              from: source.id,
              to: inserterTarget.id,
              kind: "feeds",
            });
          }
        }
      }

      return { ok: true, value: { tick: state.tick, nodes, edges } };
    },

    getStatus() {
      const avg5s: Record<ItemType, number> = {
        coal: 0,
        stone: 0,
        iron_ore: 0,
        iron_plate: 0,
        stone_brick: 0,
      };
      const items: ItemType[] = [
        "coal",
        "stone",
        "iron_ore",
        "iron_plate",
        "stone_brick",
      ];
      for (const item of items) {
        const arr = state.productionRecent[item];
        const sum = arr.reduce((a, b) => a + b, 0);
        const secs = Math.max(0.1, arr.length / TICKS_PER_SECOND);
        avg5s[item] = sum / secs;
      }
      return {
        ok: true,
        value: {
          tick: state.tick,
          player: { x: state.player.x, y: state.player.y },
          inventory: structuredClone(state.player.inventory),
          productionTotals: structuredClone(state.productionTotals),
          productionAvg5s: avg5s,
        },
      };
    },

    getGameState() {
      return {
        tick: state.tick,
        running: state.running,
        playerBusy:
          state.activePlayerCommand !== null ||
          state.player.walkPath.length > 0 ||
          state.playerCommands.length > 0,
        player: { x: state.player.x, y: state.player.y },
        inventory: structuredClone(state.player.inventory),
        productionTotals: structuredClone(state.productionTotals),
        queuedPlayerCommands: state.playerCommands.length,
        lastPlayerCommandError: state.lastPlayerCommandError,
      };
    },
  };
}
