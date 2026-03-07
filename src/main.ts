import { createPlayerApi } from './core/api/playerApi';
import { resetState } from './core/state';
import { DRILL_MINE_TICKS, FURNACE_SMELT_TICKS, TICKS_PER_SECOND } from './core/sim/constants';
import { tick } from './core/sim/tick';
import type { ActivePlayerCommand, Entity, ItemType } from './core/types';
import { WORLD_SIZE, key } from './core/types';
import { CanvasRenderer } from './render/canvasRenderer';

interface FaketorioApi {
  movePlayerTo: (x: number, y: number) => { ok: boolean; error?: string };
  placeEntity: (
    type: 'stone_furnace' | 'burner_mining_drill' | 'transport_belt' | 'burner_inserter' | 'iron_chest',
    x: number,
    y: number,
    direction: 'up' | 'right' | 'down' | 'left',
  ) => { ok: boolean; error?: string };
  removeEntity: (x: number, y: number) => { ok: boolean; error?: string };
  insertItem: (
    x: number,
    y: number,
    item: 'coal' | 'stone' | 'iron_ore' | 'iron_plate' | 'stone_brick',
    count: number,
  ) => { ok: boolean; error?: string };
  extractItem: (
    x: number,
    y: number,
    item: 'coal' | 'stone' | 'iron_ore' | 'iron_plate' | 'stone_brick',
    count: number,
  ) => { ok: boolean; error?: string; value?: number };
  step: (ticks: number) => { ok: boolean; error?: string; value?: { tick: number } };
  runActions: (
    actions: Array<
      | { op: 'movePlayerTo'; x: number; y: number }
      | { op: 'placeEntity'; type: 'stone_furnace' | 'burner_mining_drill' | 'transport_belt' | 'burner_inserter' | 'iron_chest'; x: number; y: number; direction: 'up' | 'right' | 'down' | 'left' }
      | { op: 'removeEntity'; x: number; y: number }
      | { op: 'insertItem'; x: number; y: number; item: 'coal' | 'stone' | 'iron_ore' | 'iron_plate' | 'stone_brick'; count: number }
      | { op: 'extractItem'; x: number; y: number; item: 'coal' | 'stone' | 'iron_ore' | 'iron_plate' | 'stone_brick'; count: number }
    >,
    options?: { maxTicks?: number; stopOnError?: boolean },
  ) => { ok: boolean; error?: string; value?: unknown };
  getAlerts: (sinceTick: number) => { ok: boolean; value?: { alerts: unknown[] } };
  describeArea: (x: number, y: number, w: number, h: number) => { ok: boolean; error?: string; value?: unknown };
  getEntityGraph: (filter?: {
    area?: { x: number; y: number; w: number; h: number };
    types?: Array<'stone_furnace' | 'burner_mining_drill' | 'transport_belt' | 'burner_inserter' | 'iron_chest'>;
  }) => { ok: boolean; value?: unknown };
  getStatus: () => { ok: boolean; value?: unknown };
  getGameState: () => unknown;
  start: () => void;
  pause: () => void;
  reset: () => void;
}

type ScriptAction =
  | {
      op: 'movePlayerTo';
      x: number;
      y: number;
    }
  | {
      op: 'placeEntity';
      type: 'stone_furnace' | 'burner_mining_drill' | 'transport_belt' | 'burner_inserter' | 'iron_chest';
      x: number;
      y: number;
      direction: 'up' | 'right' | 'down' | 'left';
    }
  | {
      op: 'removeEntity';
      x: number;
      y: number;
    }
  | {
      op: 'insertItem';
      x: number;
      y: number;
      item: 'coal' | 'stone' | 'iron_ore' | 'iron_plate' | 'stone_brick';
      count: number;
    }
  | {
      op: 'extractItem';
      x: number;
      y: number;
      item: 'coal' | 'stone' | 'iron_ore' | 'iron_plate' | 'stone_brick';
      count: number;
    }
  | {
      op: 'wait';
      ticks: number;
    }
  | {
      op: 'waitForIdle';
    };

declare global {
  interface Window {
    faketorio: FaketorioApi;
  }
}

const canvas = document.getElementById('game') as HTMLCanvasElement;
const hud = document.getElementById('hud') as HTMLSpanElement;
const inventoryList = document.getElementById('inventory-list') as HTMLDivElement;
const productionList = document.getElementById('production-list') as HTMLDivElement;
const alertsList = document.getElementById('alerts-list') as HTMLDivElement;
const actionsList = document.getElementById('actions-list') as HTMLDivElement;
const startBtn = document.getElementById('start-btn') as HTMLButtonElement;
const pauseBtn = document.getElementById('pause-btn') as HTMLButtonElement;
const resetBtn = document.getElementById('reset-btn') as HTMLButtonElement;
const scriptInput = document.getElementById('script-input') as HTMLTextAreaElement;
const queueScriptBtn = document.getElementById('queue-script-btn') as HTMLButtonElement;
const runQueueBtn = document.getElementById('run-queue-btn') as HTMLButtonElement;
const clearQueueBtn = document.getElementById('clear-queue-btn') as HTMLButtonElement;
const scriptStatus = document.getElementById('script-status') as HTMLSpanElement;
const entityTooltip = document.getElementById('entity-tooltip') as HTMLDivElement;

const renderer = new CanvasRenderer(canvas);
let state = resetState();
let playerApi = createPlayerApi(state);
let scriptQueue: ScriptAction[] = [];
let scriptIndex = 0;
let scriptRunning = false;
let waitTicks = 0;
let hoverTile: { x: number; y: number } | null = null;
let hoverMouse: { x: number; y: number } | null = null;
const trackedItems: ItemType[] = ['coal', 'stone', 'iron_ore', 'iron_plate', 'stone_brick'];
let actionLog: Array<{ tick: number; action: string }> = [];
let activeCommandLabel: string | null = null;

function resizeCanvasToViewport(): void {
  const sidePanelWidth = 300;
  const buffer = 40;
  const cssSize = Math.max(320, window.innerWidth - sidePanelWidth - buffer);
  renderer.resize(cssSize);
}

function setRunning(running: boolean): void {
  state.running = running;
}

function resetGame(): void {
  state = resetState();
  playerApi = createPlayerApi(state);
  scriptQueue = [];
  scriptIndex = 0;
  scriptRunning = false;
  waitTicks = 0;
  scriptStatus.textContent = '';
  hoverTile = null;
  hoverMouse = null;
  entityTooltip.style.display = 'none';
  actionLog = [];
  activeCommandLabel = null;
}

function itemCountsToText(inv: Partial<Record<ItemType, number>>): string {
  const items: ItemType[] = ['coal', 'stone', 'iron_ore', 'iron_plate', 'stone_brick'];
  const parts: string[] = [];
  for (const item of items) {
    const count = inv[item] ?? 0;
    if (count > 0) parts.push(`${item}:${count}`);
  }
  return parts.length > 0 ? parts.join(' ') : 'empty';
}

function entityTooltipText(entity: Entity): string {
  if (entity.type === 'burner_mining_drill') {
    return [
      `type: burner_mining_drill`,
      `fuel: ${entity.fuel} (burning:${entity.fuelRemaining})`,
      `progress: ${entity.progress}/${DRILL_MINE_TICKS}`,
      `output_buffer: ${entity.outputBuffer ?? 'empty'}`,
    ].join('\n');
  }

  if (entity.type === 'stone_furnace') {
    return [
      `type: stone_furnace`,
      `fuel: ${entity.fuel} (burning:${entity.fuelRemaining})`,
      `recipe: ${entity.activeRecipe ?? 'idle'}`,
      `progress: ${entity.progress}/${FURNACE_SMELT_TICKS}`,
      `input: ${itemCountsToText(entity.input)}`,
      `output: ${itemCountsToText(entity.output)}`,
    ].join('\n');
  }

  if (entity.type === 'burner_inserter') {
    return [
      `type: burner_inserter`,
      `fuel: ${entity.fuel} (burning:${entity.fuelRemaining})`,
      `cooldown: ${entity.cooldown}`,
      `direction: ${entity.direction}`,
    ].join('\n');
  }

  if (entity.type === 'transport_belt') {
    return [
      `type: transport_belt`,
      `direction: ${entity.direction}`,
      `item: ${entity.item ?? 'empty'}`,
    ].join('\n');
  }

  return [`type: iron_chest`, `contents: ${itemCountsToText(entity.inventory)}`].join('\n');
}

function updateEntityTooltip(): void {
  if (!hoverTile || !hoverMouse) {
    entityTooltip.style.display = 'none';
    return;
  }

  const entity = state.world.entities.get(key(hoverTile.x, hoverTile.y));
  if (!entity) {
    entityTooltip.style.display = 'none';
    return;
  }

  entityTooltip.textContent = [`tile: (${hoverTile.x}, ${hoverTile.y})`, entityTooltipText(entity)].join('\n');
  entityTooltip.style.display = 'block';
  entityTooltip.style.left = `${hoverMouse.x + 12}px`;
  entityTooltip.style.top = `${hoverMouse.y + 12}px`;
}

function renderKeyValueList(container: HTMLDivElement, data: Array<{ key: string; value: string }>): void {
  container.innerHTML = '';
  for (const entry of data) {
    const k = document.createElement('div');
    k.textContent = entry.key;
    const v = document.createElement('div');
    v.textContent = entry.value;
    container.append(k, v);
  }
}

function updateSidePanel(): void {
  const i = state.player.inventory;
  renderKeyValueList(inventoryList, [
    { key: 'coal', value: String(i.coal) },
    { key: 'stone', value: String(i.stone) },
    { key: 'iron_ore', value: String(i.iron_ore) },
    { key: 'iron_plate', value: String(i.iron_plate) },
    { key: 'stone_brick', value: String(i.stone_brick) },
    { key: 'burner_mining_drill', value: String(i.burner_mining_drill) },
    { key: 'transport_belt', value: String(i.transport_belt) },
    { key: 'burner_inserter', value: String(i.burner_inserter) },
    { key: 'stone_furnace', value: String(i.stone_furnace) },
    { key: 'iron_chest', value: String(i.iron_chest) },
  ]);

  const rows: Array<{ key: string; value: string }> = [];
  for (const item of trackedItems) {
    const total = state.productionTotals[item];
    const recent = state.productionRecent[item];
    const sumRecent = recent.reduce((a, b) => a + b, 0);
    const seconds = Math.max(1 / TICKS_PER_SECOND, recent.length / TICKS_PER_SECOND);
    const avgPerSecond = sumRecent / seconds;
    rows.push({ key: `${item} total`, value: String(total) });
    rows.push({ key: `${item} avg/s`, value: avgPerSecond.toFixed(2) });
  }
  renderKeyValueList(productionList, rows);
}

function updateAlertsPanel(): void {
  const maxRows = 120;
  const recent = state.alerts.slice(-maxRows);
  alertsList.innerHTML = '';

  for (let i = recent.length - 1; i >= 0; i -= 1) {
    const alert = recent[i];
    const row = document.createElement('div');
    row.className = 'alert-row';
    const pos = alert.pos ? ` @(${alert.pos[0]},${alert.pos[1]})` : '';
    row.textContent = `[t=${alert.tick}] ${alert.kind}${pos} - ${alert.message}`;
    alertsList.append(row);
  }
}

function logActionStart(action: string): void {
  actionLog.push({ tick: state.tick, action });
  if (actionLog.length > 200) actionLog = actionLog.slice(-200);
}

function formatActiveCommand(cmd: ActivePlayerCommand): string {
  if (cmd.type === 'move') return `movePlayerTo(${cmd.x},${cmd.y})`;
  return `placeEntity(${cmd.entityType},${cmd.x},${cmd.y},${cmd.direction})`;
}

function trackPlayerCommandLifecycle(): void {
  const current = state.activePlayerCommand;
  if (!activeCommandLabel && current) {
    activeCommandLabel = formatActiveCommand(current);
    logActionStart(activeCommandLabel);
    return;
  }
  if (activeCommandLabel && !current) activeCommandLabel = null;
}

function updateActionsPanel(): void {
  const recent = actionLog.slice(-120);
  actionsList.innerHTML = '';
  for (let i = recent.length - 1; i >= 0; i -= 1) {
    const entry = recent[i];
    const row = document.createElement('div');
    row.className = 'action-row';
    row.textContent = `[t=${entry.tick}] ${entry.action}`;
    actionsList.append(row);
  }
}

function parseScript(text: string): ScriptAction[] {
  const parsed = JSON.parse(text) as unknown;
  if (!Array.isArray(parsed)) {
    throw new Error('Script must be a JSON array of actions.');
  }
  return parsed as ScriptAction[];
}

function executeScriptAction(action: ScriptAction): { ok: boolean; error?: string } {
  if (action.op === 'movePlayerTo') {
    return playerApi.movePlayerTo(action.x, action.y);
  }
  if (action.op === 'placeEntity') {
    return playerApi.placeEntity(action.type, action.x, action.y, action.direction);
  }
  if (action.op === 'removeEntity') {
    logActionStart(`removeEntity(${action.x},${action.y})`);
    const result = playerApi.removeEntity(action.x, action.y);
    return result;
  }
  if (action.op === 'insertItem') {
    logActionStart(`insertItem(${action.x},${action.y},${action.item},${action.count})`);
    const result = playerApi.insertItem(action.x, action.y, action.item, action.count);
    return result;
  }
  if (action.op === 'extractItem') {
    logActionStart(`extractItem(${action.x},${action.y},${action.item},${action.count})`);
    const result = playerApi.extractItem(action.x, action.y, action.item, action.count);
    return result;
  }
  if (action.op === 'wait') {
    logActionStart(`wait(${action.ticks})`);
    waitTicks = Math.max(0, Math.floor(action.ticks));
    return { ok: true };
  }
  return { ok: false, error: 'Unknown action op.' };
}

function processScriptQueue(): void {
  if (!scriptRunning) return;
  if (scriptIndex >= scriptQueue.length) {
    scriptRunning = false;
    scriptStatus.textContent = 'Queue complete.';
    return;
  }
  if (waitTicks > 0) {
    waitTicks -= 1;
    return;
  }

  const action = scriptQueue[scriptIndex];
  if (action.op === 'waitForIdle') {
    const busy = state.activePlayerCommand !== null || state.player.walkPath.length > 0 || state.playerCommands.length > 0;
    if (busy) {
      scriptStatus.textContent = `Waiting for player (${scriptIndex + 1}/${scriptQueue.length})`;
      return;
    }
    scriptIndex += 1;
    scriptStatus.textContent = `Running ${scriptIndex}/${scriptQueue.length}`;
    return;
  }

  const result = executeScriptAction(action);
  if (!result.ok) {
    scriptRunning = false;
    scriptStatus.textContent = `Action ${scriptIndex + 1} failed: ${result.error ?? 'unknown error'}`;
    return;
  }

  scriptIndex += 1;
  scriptStatus.textContent = `Running ${scriptIndex}/${scriptQueue.length}`;
}

setInterval(() => {
  if (!state.running) return;
  tick(state);
  trackPlayerCommandLifecycle();
  processScriptQueue();
}, Math.floor(1000 / TICKS_PER_SECOND));

function drawLoop(): void {
  renderer.render(state);
  hud.textContent = `Tick ${state.tick} | Player (${state.player.x}, ${state.player.y})`;
  updateSidePanel();
  updateAlertsPanel();
  updateActionsPanel();
  updateEntityTooltip();
  requestAnimationFrame(drawLoop);
}

drawLoop();
resizeCanvasToViewport();
window.addEventListener('resize', resizeCanvasToViewport);

startBtn.addEventListener('click', () => setRunning(true));
pauseBtn.addEventListener('click', () => setRunning(false));
resetBtn.addEventListener('click', () => resetGame());
queueScriptBtn.addEventListener('click', () => {
  try {
    const actions = parseScript(scriptInput.value);
    scriptQueue.push(...actions);
    scriptStatus.textContent = `Queued ${actions.length} action(s). Total: ${scriptQueue.length}.`;
  } catch (err) {
    scriptStatus.textContent = `Script parse error: ${(err as Error).message}`;
  }
});
runQueueBtn.addEventListener('click', () => {
  if (scriptQueue.length === 0) {
    scriptStatus.textContent = 'Queue is empty.';
    return;
  }
  scriptRunning = true;
  setRunning(true);
  scriptStatus.textContent = `Running ${scriptIndex}/${scriptQueue.length}`;
});
clearQueueBtn.addEventListener('click', () => {
  scriptQueue = [];
  scriptIndex = 0;
  scriptRunning = false;
  waitTicks = 0;
  scriptStatus.textContent = 'Queue cleared.';
});

canvas.addEventListener('mousemove', (event) => {
  const rect = canvas.getBoundingClientRect();
  const normalizedX = (event.clientX - rect.left) / rect.width;
  const normalizedY = (event.clientY - rect.top) / rect.height;
  const x = Math.floor(normalizedX * WORLD_SIZE);
  const y = Math.floor(normalizedY * WORLD_SIZE);

  if (x < 0 || y < 0 || x >= WORLD_SIZE || y >= WORLD_SIZE) {
    hoverTile = null;
    hoverMouse = null;
    return;
  }

  hoverTile = { x, y };
  hoverMouse = { x: event.clientX, y: event.clientY };
});

canvas.addEventListener('mouseleave', () => {
  hoverTile = null;
  hoverMouse = null;
  entityTooltip.style.display = 'none';
});

window.faketorio = {
  movePlayerTo: (x, y) => playerApi.movePlayerTo(x, y),
  placeEntity: (type, x, y, direction) => playerApi.placeEntity(type, x, y, direction),
  removeEntity: (x, y) => {
    logActionStart(`removeEntity(${x},${y})`);
    const r = playerApi.removeEntity(x, y);
    return r;
  },
  insertItem: (x, y, item, count) => {
    logActionStart(`insertItem(${x},${y},${item},${count})`);
    const r = playerApi.insertItem(x, y, item, count);
    return r;
  },
  extractItem: (x, y, item, count) => {
    logActionStart(`extractItem(${x},${y},${item},${count})`);
    const r = playerApi.extractItem(x, y, item, count);
    return r;
  },
  step: (ticks) => {
    logActionStart(`step(${ticks})`);
    const r = playerApi.step(ticks);
    return r;
  },
  runActions: (actions, options) => {
    logActionStart(`runActions(${actions.length})`);
    const r = playerApi.runActions(actions, options);
    return r;
  },
  getAlerts: (sinceTick) => playerApi.getAlerts(sinceTick),
  describeArea: (x, y, w, h) => playerApi.describeArea(x, y, w, h),
  getEntityGraph: (filter) => playerApi.getEntityGraph(filter),
  getStatus: () => playerApi.getStatus(),
  getGameState: () => playerApi.getGameState(),
  start: () => setRunning(true),
  pause: () => setRunning(false),
  reset: () => resetGame(),
};
