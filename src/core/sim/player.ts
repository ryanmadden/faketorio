import type {
  ActivePlayerCommand,
  Direction,
  Entity,
  EntityType,
  GameState,
  PlayerCommand,
  Position,
} from '../types';
import { inBounds, key, occupiedTiles } from '../types';
import { pushAlert } from './alerts';

function isWalkableForPlayer(state: GameState, x: number, y: number): boolean {
  if (!inBounds(x, y)) return false;
  if (state.world.tiles[y][x] === 'water') return false;
  if (state.world.entities.has(key(x, y))) return false;
  return true;
}

function bfsPath(state: GameState, start: Position, goal: Position): Position[] | null {
  if (start.x === goal.x && start.y === goal.y) return [];
  if (!isWalkableForPlayer(state, goal.x, goal.y)) return null;

  const w = state.world.tiles[0].length;
  const h = state.world.tiles.length;
  const queue: Position[] = [start];
  const visited = new Set<string>([key(start.x, start.y)]);
  const parent = new Map<string, string>();

  while (queue.length > 0) {
    const cur = queue.shift() as Position;
    const next = [
      { x: cur.x + 1, y: cur.y },
      { x: cur.x - 1, y: cur.y },
      { x: cur.x, y: cur.y + 1 },
      { x: cur.x, y: cur.y - 1 },
    ];

    for (const n of next) {
      if (n.x < 0 || n.y < 0 || n.x >= w || n.y >= h) continue;
      if (!isWalkableForPlayer(state, n.x, n.y)) continue;

      const nk = key(n.x, n.y);
      if (visited.has(nk)) continue;

      visited.add(nk);
      parent.set(nk, key(cur.x, cur.y));

      if (n.x === goal.x && n.y === goal.y) {
        const path: Position[] = [];
        let cursor = nk;
        while (cursor !== key(start.x, start.y)) {
          const [cx, cy] = cursor.split(',').map(Number);
          path.push({ x: cx, y: cy });
          const p = parent.get(cursor);
          if (!p) break;
          cursor = p;
        }
        path.reverse();
        return path;
      }

      queue.push(n);
    }
  }

  return null;
}

function canBuildAt(state: GameState, entityType: EntityType, x: number, y: number): boolean {
  const tiles = occupiedTiles(entityType, x, y);
  for (const tile of tiles) {
    if (!inBounds(tile.x, tile.y)) return false;
    if (state.world.tiles[tile.y][tile.x] === 'water') return false;
    if (state.world.entities.has(key(tile.x, tile.y))) return false;
  }
  return true;
}

function distanceToFootprint(x: number, y: number, footprint: Position[]): number {
  let best = Number.POSITIVE_INFINITY;
  for (const cell of footprint) {
    const d = Math.abs(x - cell.x) + Math.abs(y - cell.y);
    if (d < best) best = d;
  }
  return best;
}

function findBestStandPosition(state: GameState, entityType: EntityType, x: number, y: number): Position | null {
  if (!canBuildAt(state, entityType, x, y)) return null;

  const footprint = occupiedTiles(entityType, x, y);
  const candidates: Position[] = [];
  for (let yy = 0; yy < state.world.tiles.length; yy += 1) {
    for (let xx = 0; xx < state.world.tiles[0].length; xx += 1) {
      if (!isWalkableForPlayer(state, xx, yy)) continue;
      if (distanceToFootprint(xx, yy, footprint) <= 10) {
        candidates.push({ x: xx, y: yy });
      }
    }
  }

  let best: { tile: Position; path: Position[] } | null = null;
  const start = { x: state.player.x, y: state.player.y };

  for (const candidate of candidates) {
    const path = bfsPath(state, start, candidate);
    if (!path) continue;
    if (!best || path.length < best.path.length) {
      best = { tile: candidate, path };
    }
  }

  if (!best) return null;
  state.player.walkPath = best.path;
  return best.tile;
}

function createEntity(type: EntityType, id: number, x: number, y: number, direction: Direction): Entity {
  if (type === 'stone_furnace') {
    return {
      id,
      type,
      x,
      y,
      direction,
      fuel: 0,
      fuelRemaining: 0,
      input: {},
      output: {},
      activeRecipe: null,
      progress: 0,
    };
  }

  if (type === 'burner_mining_drill') {
    return {
      id,
      type,
      x,
      y,
      direction,
      fuel: 0,
      fuelRemaining: 0,
      progress: 0,
      outputBuffer: null,
    };
  }

  if (type === 'transport_belt') {
    return {
      id,
      type,
      x,
      y,
      direction,
      item: null,
    };
  }

  if (type === 'iron_chest') {
    return {
      id,
      type,
      x,
      y,
      direction,
      inventory: {},
    };
  }

  return {
    id,
    type,
    x,
    y,
    direction,
    fuel: 0,
    fuelRemaining: 0,
    cooldown: 0,
  };
}

function placeEntityNow(state: GameState, entityType: EntityType, x: number, y: number, direction: Direction): boolean {
  if (!canBuildAt(state, entityType, x, y)) return false;
  if ((state.player.inventory[entityType] ?? 0) < 1) return false;

  const id = state.world.nextEntityId;
  state.world.nextEntityId += 1;
  const entity = createEntity(entityType, id, x, y, direction);
  for (const tile of occupiedTiles(entityType, x, y)) {
    state.world.entities.set(key(tile.x, tile.y), entity);
  }
  state.player.inventory[entityType] = (state.player.inventory[entityType] ?? 0) - 1;
  return true;
}

function startCommand(state: GameState, command: PlayerCommand): void {
  state.lastPlayerCommandError = null;

  if (command.type === 'move') {
    const goal = { x: command.x, y: command.y };
    const start = { x: state.player.x, y: state.player.y };
    const path = bfsPath(state, start, goal);
    if (path === null) {
      state.lastPlayerCommandError = 'Could not find walk path to target.';
      pushAlert(state, 'cannot_path', state.lastPlayerCommandError, { pos: [command.x, command.y] });
      state.activePlayerCommand = null;
      return;
    }

    state.player.walkPath = path;
    state.activePlayerCommand = command;
    return;
  }

  const stand = findBestStandPosition(state, command.entityType, command.x, command.y);
  if (!stand) {
    state.lastPlayerCommandError = 'Could not find valid build position within place radius.';
    pushAlert(state, 'cannot_path', state.lastPlayerCommandError, { pos: [command.x, command.y] });
    state.activePlayerCommand = null;
    return;
  }

  state.activePlayerCommand = {
    ...command,
    standX: stand.x,
    standY: stand.y,
  } as ActivePlayerCommand;
}

function finalizeIfReady(state: GameState): void {
  if (!state.activePlayerCommand) return;

  const cmd = state.activePlayerCommand;
  if (cmd.type === 'move') {
    if (state.player.x === cmd.x && state.player.y === cmd.y) {
      state.activePlayerCommand = null;
    }
    return;
  }

  if (state.player.x !== cmd.standX || state.player.y !== cmd.standY) return;

  const ok = placeEntityNow(state, cmd.entityType, cmd.x, cmd.y, cmd.direction);
  if (!ok) {
    state.lastPlayerCommandError = 'Placement failed at destination.';
    pushAlert(state, 'placement_failed', state.lastPlayerCommandError, { pos: [cmd.x, cmd.y] });
  }
  state.activePlayerCommand = null;
}

export function isPlayerBusy(state: GameState): boolean {
  return state.activePlayerCommand !== null || state.player.walkPath.length > 0 || state.playerCommands.length > 0;
}

export function tickPlayer(state: GameState): void {
  if (state.player.walkPath.length > 0) {
    const step = state.player.walkPath.shift() as Position;
    state.player.x = step.x;
    state.player.y = step.y;
    return;
  }

  if (!state.activePlayerCommand && state.playerCommands.length > 0) {
    const next = state.playerCommands.shift() as PlayerCommand;
    startCommand(state, next);
    return;
  }

  finalizeIfReady(state);
}
