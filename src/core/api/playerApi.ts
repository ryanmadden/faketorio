import type {
  ActivePlayerCommand,
  ApiResult,
  Alert,
  Direction,
  Entity,
  EntityType,
  GameState,
  ItemType,
  PlaceableItemType,
  Player,
} from '../types';
import { inBounds, key, occupiedTiles } from '../types';
import { getBackPosition, getFrontPosition, takeSpecificFromChest } from '../sim/helpers';
import { getAlertsSince } from '../sim/alerts';
import { TICKS_PER_SECOND } from '../sim/constants';
import { tick } from '../sim/tick';
import { isPlayerBusy } from '../sim/player';

function hasItem(player: Player, item: ItemType | PlaceableItemType, count: number): boolean {
  return (player.inventory[item] ?? 0) >= count;
}

function removeItem(player: Player, item: ItemType | PlaceableItemType, count: number): void {
  player.inventory[item] = (player.inventory[item] ?? 0) - count;
}

function addItem(player: Player, item: ItemType | PlaceableItemType, count: number): void {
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

export interface PlayerApi {
  movePlayerTo: (x: number, y: number) => ApiResult;
  placeEntity: (type: EntityType, x: number, y: number, direction: Direction) => ApiResult;
  removeEntity: (x: number, y: number) => ApiResult;
  insertItem: (x: number, y: number, item: ItemType, count: number) => ApiResult;
  extractItem: (x: number, y: number, item: ItemType, count: number) => ApiResult<number>;
  step: (ticks: number) => ApiResult<{ tick: number }>;
  runActions: (
    actions: PlayerAction[],
    options?: { maxTicks?: number; stopOnError?: boolean },
  ) => ApiResult<{
    tickStart: number;
    tickEnd: number;
    actionResults: ApiResult<unknown>[];
    stoppedReason: 'all_done' | 'failed' | 'max_ticks';
    lastError?: string;
  }>;
  getAlerts: (sinceTick: number) => ApiResult<{ alerts: Alert[] }>;
  describeArea: (x: number, y: number, w: number, h: number) => ApiResult<unknown>;
  getEntityGraph: (filter?: {
    area?: { x: number; y: number; w: number; h: number };
    types?: EntityType[];
  }) => ApiResult<unknown>;
  getStatus: () => ApiResult<unknown>;
  getGameState: () => unknown;
}

export type PlayerAction =
  | { op: 'movePlayerTo'; x: number; y: number }
  | { op: 'placeEntity'; type: EntityType; x: number; y: number; direction: Direction }
  | { op: 'removeEntity'; x: number; y: number }
  | { op: 'insertItem'; x: number; y: number; item: ItemType; count: number }
  | { op: 'extractItem'; x: number; y: number; item: ItemType; count: number };

function areaContains(
  area: { x: number; y: number; w: number; h: number },
  x: number,
  y: number,
): boolean {
  return x >= area.x && y >= area.y && x < area.x + area.w && y < area.y + area.h;
}

export function createPlayerApi(state: GameState): PlayerApi {
  return {
    movePlayerTo(x, y) {
      if (!inBounds(x, y)) return { ok: false, error: 'Out of bounds.' };
      state.playerCommands.push({ type: 'move', x, y });
      return { ok: true };
    },

    placeEntity(type, x, y, direction) {
      if (!hasItem(state.player, type, 1)) return { ok: false, error: `Missing inventory item: ${type}.` };
      const tiles = occupiedTiles(type, x, y);
      for (const tile of tiles) {
        if (!inBounds(tile.x, tile.y)) return { ok: false, error: 'Out of bounds.' };
      }
      state.playerCommands.push({ type: 'place', entityType: type, x, y, direction });
      return { ok: true };
    },

    removeEntity(x, y) {
      const k = key(x, y);
      const entity = state.world.entities.get(k);
      if (!entity) return { ok: false, error: 'No entity at tile.' };

      const tiles = occupiedTiles(entity.type, entity.x, entity.y);
      for (const tile of tiles) {
        state.world.entities.delete(key(tile.x, tile.y));
      }
      addItem(state.player, entity.type, 1);

      if (entity.type === 'transport_belt' && entity.item) {
        addItem(state.player, entity.item, 1);
      }
      if (entity.type === 'burner_mining_drill') {
        if (entity.fuel > 0) addItem(state.player, 'coal', entity.fuel);
        if (entity.outputBuffer) addItem(state.player, entity.outputBuffer, 1);
      }
      if (entity.type === 'burner_inserter' && entity.fuel > 0) {
        addItem(state.player, 'coal', entity.fuel);
      }
      if (entity.type === 'stone_furnace') {
        if (entity.fuel > 0) addItem(state.player, 'coal', entity.fuel);
        for (const [item, count] of Object.entries(entity.input)) {
          if (count && count > 0) addItem(state.player, item as ItemType, count);
        }
        for (const [item, count] of Object.entries(entity.output)) {
          if (count && count > 0) addItem(state.player, item as ItemType, count);
        }
      }
      if (entity.type === 'iron_chest') {
        for (const [item, count] of Object.entries(entity.inventory)) {
          if (count && count > 0) addItem(state.player, item as ItemType, count);
        }
      }

      return { ok: true };
    },

    insertItem(x, y, item, count) {
      if (count <= 0) return { ok: false, error: 'Count must be positive.' };
      if (!hasItem(state.player, item, count)) return { ok: false, error: 'Insufficient player inventory.' };

      const entity = state.world.entities.get(key(x, y));
      if (!entity) return { ok: false, error: 'No entity at tile.' };

      let inserted = 0;
      if (entity.type === 'transport_belt') {
        if (count > 1) return { ok: false, error: 'Belts accept one item at a time.' };
        if (entity.item !== null) return { ok: false, error: 'Belt tile is occupied.' };
        entity.item = item;
        inserted = 1;
      }

      if (entity.type === 'burner_mining_drill') {
        if (item !== 'coal') return { ok: false, error: 'Drill accepts only coal directly.' };
        entity.fuel += count;
        inserted = count;
      }

      if (entity.type === 'burner_inserter') {
        if (item !== 'coal') return { ok: false, error: 'Inserter accepts only coal directly.' };
        entity.fuel += count;
        inserted = count;
      }

      if (entity.type === 'stone_furnace') {
        if (item === 'coal') {
          entity.fuel += count;
          inserted = count;
        } else if (item === 'iron_ore' || item === 'stone') {
          entity.input[item] = (entity.input[item] ?? 0) + count;
          inserted = count;
        } else {
          return { ok: false, error: 'Furnace only accepts coal, iron_ore, or stone.' };
        }
      }

      if (entity.type === 'iron_chest') {
        entity.inventory[item] = (entity.inventory[item] ?? 0) + count;
        inserted = count;
      }

      if (inserted === 0) {
        return { ok: false, error: 'Item could not be inserted.' };
      }

      removeItem(state.player, item, inserted);
      return { ok: true };
    },

    extractItem(x, y, item, count) {
      if (count <= 0) return { ok: false, error: 'Count must be positive.' };

      const entity = state.world.entities.get(key(x, y));
      if (!entity) return { ok: false, error: 'No entity at tile.' };

      let extracted = 0;
      if (entity.type === 'transport_belt') {
        if (entity.item === item && count >= 1) {
          entity.item = null;
          extracted = 1;
        }
      }

      if (entity.type === 'burner_mining_drill') {
        if (entity.outputBuffer === item && count >= 1) {
          entity.outputBuffer = null;
          extracted = 1;
        }
      }

      if (entity.type === 'stone_furnace') {
        const available = entity.output[item] ?? 0;
        extracted = Math.min(available, count);
        if (extracted > 0) {
          entity.output[item] = available - extracted;
        }
      }
      if (entity.type === 'iron_chest') {
        extracted = takeSpecificFromChest(entity, item, count);
      }

      if (extracted === 0) return { ok: false, error: 'No matching item to extract.' };
      addItem(state.player, item, extracted);
      return { ok: true, value: extracted };
    },

    step(ticks) {
      if (ticks <= 0) return { ok: false, error: 'ticks must be positive.' };
      const n = Math.floor(ticks);
      for (let i = 0; i < n; i += 1) {
        tick(state);
      }
      return { ok: true, value: { tick: state.tick } };
    },

    runActions(actions, options) {
      const maxTicks = Math.max(1, Math.floor(options?.maxTicks ?? 1000));
      const stopOnError = options?.stopOnError ?? true;
      const tickStart = state.tick;
      const actionResults: ApiResult<unknown>[] = [];
      let ticksUsed = 0;

      for (const action of actions) {
        let result: ApiResult<unknown>;
        if (action.op === 'movePlayerTo') {
          result = this.movePlayerTo(action.x, action.y);
        } else if (action.op === 'placeEntity') {
          result = this.placeEntity(action.type, action.x, action.y, action.direction);
        } else if (action.op === 'removeEntity') {
          result = this.removeEntity(action.x, action.y);
        } else if (action.op === 'insertItem') {
          result = this.insertItem(action.x, action.y, action.item, action.count);
        } else {
          result = this.extractItem(action.x, action.y, action.item, action.count);
        }

        actionResults.push(result);
        if (!result.ok && stopOnError) {
          return {
            ok: false,
            error: result.error ?? 'action failed',
            value: {
              tickStart,
              tickEnd: state.tick,
              actionResults,
              stoppedReason: 'failed',
              lastError: result.error,
            },
          };
        }

        while (isPlayerBusy(state) && ticksUsed < maxTicks) {
          tick(state);
          ticksUsed += 1;
        }
        if (isPlayerBusy(state) && ticksUsed >= maxTicks) {
          return {
            ok: true,
            value: {
              tickStart,
              tickEnd: state.tick,
              actionResults,
              stoppedReason: 'max_ticks',
              lastError: 'maxTicks reached while processing queued player actions',
            },
          };
        }

        if (state.lastPlayerCommandError && stopOnError) {
          return {
            ok: false,
            error: state.lastPlayerCommandError,
            value: {
              tickStart,
              tickEnd: state.tick,
              actionResults,
              stoppedReason: 'failed',
              lastError: state.lastPlayerCommandError,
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
          stoppedReason: 'all_done',
          lastError: state.lastPlayerCommandError ?? undefined,
        },
      };
    },

    getAlerts(sinceTick) {
      return { ok: true, value: { alerts: getAlertsSince(state, sinceTick) } };
    },

    describeArea(x, y, w, h) {
      const area = { x, y, w, h };
      if (w <= 0 || h <= 0) return { ok: false, error: 'w and h must be positive.' };

      const counts: Record<string, number> = {};
      const entities: Array<{ id: number; type: EntityType; x: number; y: number; dir: Direction }> = [];
      const seen = new Set<number>();

      for (let yy = y; yy < y + h; yy += 1) {
        for (let xx = x; xx < x + w; xx += 1) {
          if (!inBounds(xx, yy)) continue;
          counts[state.world.tiles[yy][xx]] = (counts[state.world.tiles[yy][xx]] ?? 0) + 1;
          const resource = state.world.resources[yy][xx];
          if (resource) {
            counts[resource.type] = (counts[resource.type] ?? 0) + 1;
          }
          const e = state.world.entities.get(key(xx, yy));
          if (!e) continue;
          if (seen.has(e.id)) continue;
          seen.add(e.id);
          counts[e.type] = (counts[e.type] ?? 0) + 1;
          entities.push({ id: e.id, type: e.type, x: e.x, y: e.y, dir: e.direction });
        }
      }

      return { ok: true, value: { tick: state.tick, area, counts, entities } };
    },

    getEntityGraph(filter) {
      const nodes: Array<{ id: number; type: EntityType; pos: [number, number]; dir: Direction }> = [];
      const edges: Array<{ from: number; to: number; kind: 'outputs_to' | 'inserts_into' | 'feeds' }> = [];
      const byId = new Map<number, Entity>();
      for (const entity of uniqueEntities(state)) {
        if (filter?.types && !filter.types.includes(entity.type)) continue;
        if (filter?.area && !areaContains(filter.area, entity.x, entity.y)) continue;
        byId.set(entity.id, entity);
        nodes.push({ id: entity.id, type: entity.type, pos: [entity.x, entity.y], dir: entity.direction });
      }

      for (const entity of byId.values()) {
        const front = getFrontPosition(entity);
        const target = state.world.entities.get(key(front.x, front.y));
        if (entity.type === 'transport_belt' || entity.type === 'burner_mining_drill') {
          if (target && byId.has(target.id)) {
            edges.push({ from: entity.id, to: target.id, kind: 'outputs_to' });
          }
        }
        if (entity.type === 'burner_inserter') {
          const back = getBackPosition(entity);
          const source = state.world.entities.get(key(back.x, back.y));
          if (target && byId.has(target.id)) {
            edges.push({ from: entity.id, to: target.id, kind: 'inserts_into' });
          }
          if (source && target && byId.has(source.id) && byId.has(target.id)) {
            edges.push({ from: source.id, to: target.id, kind: 'feeds' });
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
      const items: ItemType[] = ['coal', 'stone', 'iron_ore', 'iron_plate', 'stone_brick'];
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
        player: structuredClone(state.player),
        activePlayerCommand: structuredClone(state.activePlayerCommand as ActivePlayerCommand | null),
        queuedPlayerCommands: state.playerCommands.length,
        lastPlayerCommandError: state.lastPlayerCommandError,
        world: {
          tiles: state.world.tiles,
          resources: state.world.resources,
          entities: uniqueEntities(state).map((e) => structuredClone(e)),
        },
      };
    },
  };
}
