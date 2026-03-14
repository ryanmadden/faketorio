import { createPlayerApi } from "./core/api/playerApi";
import { resetState } from "./core/state";
import {
  DRILL_MINE_TICKS,
  FURNACE_SMELT_TICKS,
  TICKS_PER_SECOND,
} from "./core/sim/constants";
import { tick } from "./core/sim/tick";
import type { ActivePlayerCommand, Entity, ItemType } from "./core/types";
import { WORLD_SIZE, key } from "./core/types";
import { getEntityPorts } from "./core/ports";
import type {
  AgentAction,
  AgentActionReasonCode,
  AgentBridgeActionResult,
  AgentBridgeBatchResult,
  AgentBridgePollResponse,
  AgentBridgeReadName,
  AgentBridgeReadResult,
  AgentBridgeSubmitResultRequest,
  AgentRunObservation,
  CreateAgentRunRequest,
  CreateAgentRunResponse,
  FinalizeAgentRunRequest,
  NextAgentChunkRequest,
  NextAgentChunkResponse,
  RunLog,
  RunLogEvent,
} from "./agentContracts";
import { CanvasRenderer } from "./render/canvasRenderer";

interface FaketorioApi {
  movePlayerTo: (x: number, y: number) => { ok: boolean; error?: string };
  mineResource: (x: number, y: number) => { ok: boolean; error?: string };
  rotateEntity: (
    x: number,
    y: number,
    direction: "up" | "right" | "down" | "left"
  ) => { ok: boolean; error?: string };
  placeEntity: (
    type:
      | "stone_furnace"
      | "burner_mining_drill"
      | "transport_belt"
      | "burner_inserter"
      | "iron_chest",
    x: number,
    y: number,
    direction: "up" | "right" | "down" | "left"
  ) => { ok: boolean; error?: string };
  removeEntity: (x: number, y: number) => { ok: boolean; error?: string };
  insertItem: (
    x: number,
    y: number,
    item: "coal" | "stone" | "iron_ore" | "iron_plate" | "stone_brick",
    count: number
  ) => { ok: boolean; error?: string };
  extractItem: (
    x: number,
    y: number,
    item: "coal" | "stone" | "iron_ore" | "iron_plate" | "stone_brick",
    count: number
  ) => { ok: boolean; error?: string; value?: number };
  step: (ticks: number) => {
    ok: boolean;
    error?: string;
    value?: { tick: number };
  };
  runActions: (
    actions: Array<
      | { op: "movePlayerTo"; x: number; y: number }
      | { op: "mineResource"; x: number; y: number; count?: number }
      | {
          op: "rotateEntity";
          x: number;
          y: number;
          direction: "up" | "right" | "down" | "left";
        }
      | {
          op: "placeEntity";
          type:
            | "stone_furnace"
            | "burner_mining_drill"
            | "transport_belt"
            | "burner_inserter"
            | "iron_chest";
          x: number;
          y: number;
          direction: "up" | "right" | "down" | "left";
        }
      | { op: "removeEntity"; x: number; y: number }
      | {
          op: "insertItem";
          x: number;
          y: number;
          item: "coal" | "stone" | "iron_ore" | "iron_plate" | "stone_brick";
          count: number;
        }
      | {
          op: "extractItem";
          x: number;
          y: number;
          item: "coal" | "stone" | "iron_ore" | "iron_plate" | "stone_brick";
          count: number;
        }
    >,
    options?: { maxTicks?: number; stopOnError?: boolean }
  ) => { ok: boolean; error?: string; value?: unknown };
  getAlerts: (sinceTick: number) => {
    ok: boolean;
    value?: { alerts: unknown[] };
  };
  describeArea: (
    x: number,
    y: number,
    w: number,
    h: number
  ) => { ok: boolean; error?: string; value?: unknown };
  getAreaTiles: (
    x: number,
    y: number,
    w: number,
    h: number
  ) => { ok: boolean; error?: string; value?: unknown };
  getEntityPorts: (filter?: {
    area?: { x: number; y: number; w: number; h: number };
    types?: Array<
      | "stone_furnace"
      | "burner_mining_drill"
      | "transport_belt"
      | "burner_inserter"
      | "iron_chest"
    >;
  }) => { ok: boolean; value?: unknown };
  getPortRules: () => { ok: boolean; value?: { lines: string[] } };
  getEntityGraph: (filter?: {
    area?: { x: number; y: number; w: number; h: number };
    types?: Array<
      | "stone_furnace"
      | "burner_mining_drill"
      | "transport_belt"
      | "burner_inserter"
      | "iron_chest"
    >;
  }) => { ok: boolean; value?: unknown };
  getStatus: () => { ok: boolean; value?: unknown };
  getGameState: () => unknown;
  start: () => void;
  pause: () => void;
  reset: () => void;
}

type ScriptAction = AgentAction;

interface AgentRunSession {
  runId: string;
  model: string;
  secondsLimit: number;
  tickLimit: number;
  startTick: number;
  startedAt: string;
  requestInFlight: boolean;
  lastAlertTick: number;
  runLog: {
    events: RunLogEvent[];
    snapshots: Array<{ tick: number; state: unknown }>;
    initialState: unknown;
  };
  bridgePollInFlight: boolean;
  activeBridgeAction: {
    requestId: string;
    action: AgentAction;
    tickStart: number;
    deadlineTick: number;
    waitRemainingTicks: number;
    started: boolean;
    submitting: boolean;
    mineRequestedCount: number;
    mineCompletedCount: number;
    mineStartInventory: { coal: number; stone: number; iron_ore: number };
  } | null;
}

declare global {
  interface Window {
    faketorio: FaketorioApi;
  }
}

const canvas = document.getElementById("game") as HTMLCanvasElement;
const hud = document.getElementById("hud") as HTMLSpanElement;
const inventoryList = document.getElementById(
  "inventory-list"
) as HTMLDivElement;
const productionList = document.getElementById(
  "production-list"
) as HTMLDivElement;
const alertsList = document.getElementById("alerts-list") as HTMLDivElement;
const actionsList = document.getElementById("actions-list") as HTMLDivElement;
const startBtn = document.getElementById("start-btn") as HTMLButtonElement;
const pauseBtn = document.getElementById("pause-btn") as HTMLButtonElement;
const resetBtn = document.getElementById("reset-btn") as HTMLButtonElement;
const toggleScriptEditorBtn = document.getElementById(
  "toggle-script-editor-btn"
) as HTMLButtonElement;
const scriptPanel = document.getElementById("script-panel") as HTMLDivElement;
const scriptInput = document.getElementById(
  "script-input"
) as HTMLTextAreaElement;
const queueScriptBtn = document.getElementById(
  "queue-script-btn"
) as HTMLButtonElement;
const runQueueBtn = document.getElementById(
  "run-queue-btn"
) as HTMLButtonElement;
const clearQueueBtn = document.getElementById(
  "clear-queue-btn"
) as HTMLButtonElement;
const scriptStatus = document.getElementById(
  "script-status"
) as HTMLSpanElement;
const entityTooltip = document.getElementById(
  "entity-tooltip"
) as HTMLDivElement;
const agentModelInput = document.getElementById(
  "agent-model-input"
) as HTMLInputElement;
const agentSecondsInput = document.getElementById(
  "agent-seconds-input"
) as HTMLInputElement;
const runAgentBtn = document.getElementById(
  "run-agent-btn"
) as HTMLButtonElement;
const agentStatus = document.getElementById("agent-status") as HTMLSpanElement;

const renderer = new CanvasRenderer(canvas);
let state = resetState();
let playerApi = createPlayerApi(state);
let scriptQueue: ScriptAction[] = [];
let scriptIndex = 0;
let scriptRunning = false;
let waitTicks = 0;
let hoverTile: { x: number; y: number } | null = null;
let hoverMouse: { x: number; y: number } | null = null;
const trackedItems: ItemType[] = [
  "coal",
  "stone",
  "iron_ore",
  "iron_plate",
  "stone_brick",
];
let actionLog: Array<{ tick: number; action: string }> = [];
let activeCommandLabel: string | null = null;
let agentRun: AgentRunSession | null = null;

const AGENT_SERVER_BASE = "http://localhost:8787";
const AGENT_OBJECTIVE_ID = "iron_plate_rate";
const AGENT_PROMPT_VERSION = "v2";
const AGENT_OBJECTIVE_TEXT =
  "Maintain at least 4 iron plates per second (rolling productionRecent average).";
const AGENT_SNAPSHOT_EVERY_TICKS = 50;

function resizeCanvasToViewport(): void {
  const sidePanelWidth = 300;
  const widthBuffer = 56;
  const toolbarHeight =
    (
      document.querySelector(".toolbar") as HTMLDivElement | null
    )?.getBoundingClientRect().height ?? 0;
  const scriptPanelHeight = scriptPanel.classList.contains("hidden")
    ? 0
    : scriptPanel.getBoundingClientRect().height;
  const measuredBottomPanelsHeight =
    (
      document.querySelector(".bottom-panels") as HTMLDivElement | null
    )?.getBoundingClientRect().height ?? 0;
  const bottomPanelsHeight = Math.min(
    100,
    Math.max(30, measuredBottomPanelsHeight || 90)
  );
  const heightBuffer = 40;
  const maxByWidth = window.innerWidth - sidePanelWidth - widthBuffer;
  const maxByHeight =
    window.innerHeight -
    toolbarHeight -
    scriptPanelHeight -
    bottomPanelsHeight -
    heightBuffer;
  const cssSize = Math.max(220, Math.floor(Math.min(maxByWidth, maxByHeight)));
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
  agentRun = null;
  waitTicks = 0;
  scriptStatus.textContent = "";
  agentStatus.textContent = "";
  hoverTile = null;
  hoverMouse = null;
  entityTooltip.style.display = "none";
  actionLog = [];
  activeCommandLabel = null;
}

function itemCountsToText(inv: Partial<Record<ItemType, number>>): string {
  const items: ItemType[] = [
    "coal",
    "stone",
    "iron_ore",
    "iron_plate",
    "stone_brick",
  ];
  const parts: string[] = [];
  for (const item of items) {
    const count = inv[item] ?? 0;
    if (count > 0) parts.push(`${item}:${count}`);
  }
  return parts.length > 0 ? parts.join(" ") : "empty";
}

function entityTooltipText(entity: Entity): string {
  const ports = getEntityPorts(entity);
  const outputPorts =
    ports.outputPorts.length > 0
      ? ports.outputPorts.map((p) => `(${p.x},${p.y})`).join(" ")
      : "none";
  const inputPorts =
    ports.inputPorts.length > 0
      ? ports.inputPorts.map((p) => `(${p.x},${p.y})`).join(" ")
      : "none";
  if (entity.type === "burner_mining_drill") {
    return [
      `type: burner_mining_drill`,
      `fuel: ${entity.fuel} (burning:${entity.fuelRemaining})`,
      `progress: ${entity.progress}/${DRILL_MINE_TICKS}`,
      `output_buffer: ${entity.outputBuffer ?? "empty"}`,
      `output_ports: ${outputPorts}`,
      `input_ports: ${inputPorts}`,
    ].join("\n");
  }

  if (entity.type === "stone_furnace") {
    return [
      `type: stone_furnace`,
      `fuel: ${entity.fuel} (burning:${entity.fuelRemaining})`,
      `recipe: ${entity.activeRecipe ?? "idle"}`,
      `progress: ${entity.progress}/${FURNACE_SMELT_TICKS}`,
      `input: ${itemCountsToText(entity.input)}`,
      `output: ${itemCountsToText(entity.output)}`,
      `output_ports: ${outputPorts}`,
      `input_ports: ${inputPorts}`,
    ].join("\n");
  }

  if (entity.type === "burner_inserter") {
    return [
      `type: burner_inserter`,
      `fuel: ${entity.fuel} (burning:${entity.fuelRemaining})`,
      `cooldown: ${entity.cooldown}`,
      `direction: ${entity.direction}`,
      `output_ports: ${outputPorts}`,
      `input_ports: ${inputPorts}`,
    ].join("\n");
  }

  if (entity.type === "transport_belt") {
    return [
      `type: transport_belt`,
      `direction: ${entity.direction}`,
      `item: ${entity.item ?? "empty"}`,
      `output_ports: ${outputPorts}`,
      `input_ports: ${inputPorts}`,
    ].join("\n");
  }

  return [
    `type: iron_chest`,
    `contents: ${itemCountsToText(entity.inventory)}`,
    `output_ports: ${outputPorts}`,
    `input_ports: ${inputPorts}`,
  ].join("\n");
}

function updateEntityTooltip(): void {
  if (!hoverTile || !hoverMouse) {
    entityTooltip.style.display = "none";
    return;
  }

  const entity = state.world.entities.get(key(hoverTile.x, hoverTile.y));
  const lines: string[] = [`tile: (${hoverTile.x}, ${hoverTile.y})`];
  if (entity) {
    lines.push(entityTooltipText(entity));
  } else {
    lines.push("type: empty");
  }

  entityTooltip.textContent = lines.join("\n");
  entityTooltip.style.display = "block";
  entityTooltip.style.left = `${hoverMouse.x + 12}px`;
  entityTooltip.style.top = `${hoverMouse.y + 12}px`;
}

function renderKeyValueList(
  container: HTMLDivElement,
  data: Array<{ key: string; value: string }>
): void {
  container.innerHTML = "";
  for (const entry of data) {
    const k = document.createElement("div");
    k.textContent = entry.key;
    const v = document.createElement("div");
    v.textContent = entry.value;
    container.append(k, v);
  }
}

function updateSidePanel(): void {
  const i = state.player.inventory;
  renderKeyValueList(inventoryList, [
    { key: "coal", value: String(i.coal) },
    { key: "stone", value: String(i.stone) },
    { key: "iron_ore", value: String(i.iron_ore) },
    { key: "iron_plate", value: String(i.iron_plate) },
    { key: "stone_brick", value: String(i.stone_brick) },
    { key: "burner_mining_drill", value: String(i.burner_mining_drill) },
    { key: "transport_belt", value: String(i.transport_belt) },
    { key: "burner_inserter", value: String(i.burner_inserter) },
    { key: "stone_furnace", value: String(i.stone_furnace) },
    { key: "iron_chest", value: String(i.iron_chest) },
  ]);

  const rows: Array<{ key: string; value: string }> = [];
  for (const item of trackedItems) {
    const total = state.productionTotals[item];
    const recent = state.productionRecent[item];
    const sumRecent = recent.reduce((a, b) => a + b, 0);
    const seconds = Math.max(
      1 / TICKS_PER_SECOND,
      recent.length / TICKS_PER_SECOND
    );
    const avgPerSecond = sumRecent / seconds;
    rows.push({ key: `${item} total`, value: String(total) });
    rows.push({ key: `${item} avg/s`, value: avgPerSecond.toFixed(2) });
  }
  renderKeyValueList(productionList, rows);
}

function updateAlertsPanel(): void {
  const maxRows = 120;
  const recent = state.alerts.slice(-maxRows);
  alertsList.innerHTML = "";

  for (let i = recent.length - 1; i >= 0; i -= 1) {
    const alert = recent[i];
    const row = document.createElement("div");
    row.className = "alert-row";
    const pos = alert.pos ? ` @(${alert.pos[0]},${alert.pos[1]})` : "";
    row.textContent = `[t=${alert.tick}] ${alert.kind}${pos} - ${alert.message}`;
    alertsList.append(row);
  }
}

function logActionStart(action: string): void {
  actionLog.push({ tick: state.tick, action });
  if (actionLog.length > 200) actionLog = actionLog.slice(-200);
}

function formatActiveCommand(cmd: ActivePlayerCommand): string {
  if (cmd.type === "move") return `movePlayerTo(${cmd.x},${cmd.y})`;
  if (cmd.type === "mine") return `mineResource(${cmd.x},${cmd.y})`;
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
  actionsList.innerHTML = "";
  for (let i = recent.length - 1; i >= 0; i -= 1) {
    const entry = recent[i];
    const row = document.createElement("div");
    row.className = "action-row";
    row.textContent = `[t=${entry.tick}] ${entry.action}`;
    actionsList.append(row);
  }
}

function parseScript(text: string): ScriptAction[] {
  const parsed = JSON.parse(text) as unknown;
  if (!Array.isArray(parsed)) {
    throw new Error("Script must be a JSON array of actions.");
  }
  return parsed as ScriptAction[];
}

function recordRunEvent(type: RunLogEvent["type"], data: unknown): void {
  if (!agentRun) return;
  agentRun.runLog.events.push({ tick: state.tick, type, data });
}

function maybeSnapshotRun(): void {
  if (!agentRun) return;
  const shouldSnap = state.tick % AGENT_SNAPSHOT_EVERY_TICKS === 0;
  if (!shouldSnap) return;
  agentRun.runLog.snapshots.push({
    tick: state.tick,
    state: playerApi.getGameState(),
  });
}

function isPlayerBusy(): boolean {
  return (
    state.activePlayerCommand !== null ||
    state.player.walkPath.length > 0 ||
    state.playerCommands.length > 0
  );
}

function buildAgentObservation(): AgentRunObservation {
  const statusRes = playerApi.getStatus();
  const areaRes = playerApi.describeArea(0, 0, WORLD_SIZE, WORLD_SIZE);
  const areaTilesRes = playerApi.getAreaTiles(0, 0, WORLD_SIZE, WORLD_SIZE);
  const entityPortsRes = playerApi.getEntityPorts();
  const portRulesRes = playerApi.getPortRules();
  const graphRes = playerApi.getEntityGraph();
  const alertsRes = playerApi.getAlerts(agentRun?.lastAlertTick ?? 0);
  if (agentRun) {
    agentRun.lastAlertTick = state.tick;
  }
  const canonicalEntities = (
    (
      entityPortsRes.value as {
        entities?: Array<{
          id: number;
          type:
            | "stone_furnace"
            | "burner_mining_drill"
            | "transport_belt"
            | "burner_inserter"
            | "iron_chest";
          x: number;
          y: number;
          dir: "up" | "right" | "down" | "left";
          ports: {
            footprintTiles: Array<{ x: number; y: number }>;
            inputPorts: Array<{ x: number; y: number }>;
            outputPorts: Array<{ x: number; y: number }>;
          };
        }>;
      }
    ).entities ?? []
  ).map((entity) => ({
    id: entity.id,
    type: entity.type,
    x: entity.x,
    y: entity.y,
    direction: entity.dir,
    footprint: entity.ports.footprintTiles,
    inputPorts: entity.ports.inputPorts,
    outputPorts: entity.ports.outputPorts,
  }));

  return {
    tick: state.tick,
    tickLimit: agentRun?.tickLimit ?? 0,
    remainingTicks: Math.max(0, (agentRun?.tickLimit ?? 0) - state.tick),
    objective: AGENT_OBJECTIVE_TEXT,
    status: statusRes.value ?? {},
    entities: canonicalEntities,
    area: areaRes.value,
    areaTiles: areaTilesRes.value as AgentRunObservation["areaTiles"],
    entityPorts: entityPortsRes.value as AgentRunObservation["entityPorts"],
    portRules: portRulesRes.value?.lines ?? [],
    entityGraph: graphRes.value,
    alerts: alertsRes.value?.alerts ?? [],
    recentActions: actionLog.slice(-20),
  };
}

async function requestAgentChunk(): Promise<void> {
  if (!agentRun || agentRun.requestInFlight) return;
  if (state.tick >= agentRun.tickLimit) return;

  agentRun.requestInFlight = true;
  const observation = buildAgentObservation();
  recordRunEvent("agent_request", { tick: state.tick, observation });
  agentStatus.textContent = "Agent planning/executing turn...";

  try {
    const payload: NextAgentChunkRequest = {
      observation,
      maxActions: 14,
    };
    const response = await fetch(
      `${AGENT_SERVER_BASE}/api/agent/runs/${agentRun.runId}/next`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }
    );
    if (!response.ok) {
      const text = await response.text();
      throw new Error(
        `Agent turn request failed (${response.status}): ${text}`
      );
    }
    const body = (await response.json()) as NextAgentChunkResponse;
    recordRunEvent("agent_response", {
      assistantSummary: body.assistantSummary,
      finalOutput: body.finalOutput,
      toolResults: body.toolResults ?? [],
    });
    agentStatus.textContent = "Turn complete.";
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Unknown agent error";
    recordRunEvent("run_error", { message });
    await stopAgentRun("agent_error", message);
  } finally {
    if (agentRun) {
      agentRun.requestInFlight = false;
    }
  }
}

function toBridgeActionResult(
  tickStart: number,
  result: { ok: boolean; error?: string; value?: unknown },
  status: AgentBridgeActionResult["status"]
): AgentBridgeActionResult {
  return {
    ok: result.ok && status !== "timeout",
    status,
    tickStart,
    tickEnd: state.tick,
    alerts: currentAlertsSnapshot(),
    reasonCode: result.ok ? undefined : reasonCodeFromMessage(result.error),
    message: result.error,
    value: result.value,
  };
}

function toBridgeBatchResult(result: {
  ok: boolean;
  error?: string;
  value?: unknown;
}): AgentBridgeBatchResult {
  const valueObj = (result.value ?? {}) as Record<string, unknown>;
  const tickStart =
    typeof valueObj.tickStart === "number" ? valueObj.tickStart : state.tick;
  const tickEnd =
    typeof valueObj.tickEnd === "number" ? valueObj.tickEnd : state.tick;
  const stoppedReason =
    typeof valueObj.stoppedReason === "string" ? valueObj.stoppedReason : "";
  const message =
    result.error ??
    (typeof valueObj.lastError === "string" ? valueObj.lastError : undefined);
  const status: AgentBridgeBatchResult["status"] = !result.ok
    ? "executed_failed"
    : stoppedReason === "max_ticks"
    ? "timeout"
    : "executed_success";

  return {
    ok: result.ok && status !== "timeout",
    status,
    tickStart,
    tickEnd,
    alerts: currentAlertsSnapshot(),
    reasonCode: message ? reasonCodeFromMessage(message) : undefined,
    message,
    value: result.value,
  };
}

function snapshotMineInventory(): {
  coal: number;
  stone: number;
  iron_ore: number;
} {
  return {
    coal: state.player.inventory.coal ?? 0,
    stone: state.player.inventory.stone ?? 0,
    iron_ore: state.player.inventory.iron_ore ?? 0,
  };
}

function mineInventoryDelta(before: {
  coal: number;
  stone: number;
  iron_ore: number;
}): {
  item: "coal" | "stone" | "iron_ore" | null;
  count: number;
  added: Record<"coal" | "stone" | "iron_ore", number>;
} {
  const added = {
    coal: Math.max(0, (state.player.inventory.coal ?? 0) - before.coal),
    stone: Math.max(0, (state.player.inventory.stone ?? 0) - before.stone),
    iron_ore: Math.max(
      0,
      (state.player.inventory.iron_ore ?? 0) - before.iron_ore
    ),
  };
  const entries = Object.entries(added) as Array<
    ["coal" | "stone" | "iron_ore", number]
  >;
  const nonZero = entries.filter(([, count]) => count > 0);
  if (nonZero.length === 1) {
    return { item: nonZero[0][0], count: nonZero[0][1], added };
  }
  return {
    item: null,
    count: nonZero.reduce((sum, [, c]) => sum + c, 0),
    added,
  };
}

function currentAlertsSnapshot(): unknown[] {
  const activeNoFuel = state.noFuelAlertedEntityIds;
  const activeBlocked = state.outputBlockedEntityIds;
  const selected: unknown[] = [];
  const seen = new Set<string>();

  for (let i = state.alerts.length - 1; i >= 0; i -= 1) {
    const alert = state.alerts[i];
    if (alert.kind === "entity_no_fuel") {
      if (!alert.entityId || !activeNoFuel.has(alert.entityId)) continue;
      const k = `entity_no_fuel:${alert.entityId}`;
      if (seen.has(k)) continue;
      seen.add(k);
      selected.push(alert);
      continue;
    }
    if (alert.kind === "output_blocked") {
      if (!alert.entityId || !activeBlocked.has(alert.entityId)) continue;
      const k = `output_blocked:${alert.entityId}`;
      if (seen.has(k)) continue;
      seen.add(k);
      selected.push(alert);
      continue;
    }
    if (
      (alert.kind === "cannot_path" || alert.kind === "placement_failed") &&
      state.lastPlayerCommandError === alert.message
    ) {
      const k = `${alert.kind}:${alert.message}:${alert.pos?.[0] ?? ""}:${
        alert.pos?.[1] ?? ""
      }`;
      if (seen.has(k)) continue;
      seen.add(k);
      selected.push(alert);
    }
  }

  selected.reverse();
  return selected;
}

function placedEntityToolValue(
  action: Extract<AgentAction, { op: "placeEntity" }>
): unknown {
  const entity = state.world.entities.get(key(action.x, action.y));
  if (!entity || entity.type !== action.type) {
    return {
      placed: false,
      message: "Entity not found at expected anchor tile after placement.",
    };
  }
  const ports = getEntityPorts(entity);
  return {
    placed: true,
    entity: {
      id: entity.id,
      type: entity.type,
      x: entity.x,
      y: entity.y,
      direction: entity.direction,
      footprint: ports.footprintTiles,
      inputPorts: ports.inputPorts,
      outputPorts: ports.outputPorts,
    },
  };
}

function entityStateToolValueAt(x: number, y: number): unknown {
  const entity = state.world.entities.get(key(x, y));
  if (!entity) {
    return {
      entityFound: false,
      message: "No entity at tile.",
    };
  }
  const ports = getEntityPorts(entity);
  return {
    entityFound: true,
    entity: structuredClone(entity),
    ports: {
      footprint: ports.footprintTiles,
      inputPorts: ports.inputPorts,
      outputPorts: ports.outputPorts,
    },
  };
}

function inventorySnapshot(): Record<string, number> {
  return { ...state.player.inventory };
}

function inventoryDelta(
  before: Record<string, number>,
  after: Record<string, number>
): Record<string, number> {
  const keys = new Set<string>([...Object.keys(before), ...Object.keys(after)]);
  const delta: Record<string, number> = {};
  for (const k of keys) {
    const diff = (after[k] ?? 0) - (before[k] ?? 0);
    if (diff !== 0) delta[k] = diff;
  }
  return delta;
}

function entityItemCount(entity: Entity | null, item: ItemType): number {
  if (!entity) return 0;
  if (entity.type === "transport_belt") return entity.item === item ? 1 : 0;
  if (entity.type === "burner_mining_drill")
    return entity.outputBuffer === item ? 1 : 0;
  if (entity.type === "burner_inserter")
    return item === "coal" ? entity.fuel : 0;
  if (entity.type === "stone_furnace") {
    if (item === "coal") return entity.fuel;
    return (entity.input[item] ?? 0) + (entity.output[item] ?? 0);
  }
  return entity.inventory[item] ?? 0;
}

function flowEntitySummary(entity: Entity | null): unknown {
  if (!entity) return null;
  if (entity.type === "transport_belt") {
    return {
      id: entity.id,
      type: entity.type,
      x: entity.x,
      y: entity.y,
      item: entity.item,
    };
  }
  if (entity.type === "burner_mining_drill") {
    return {
      id: entity.id,
      type: entity.type,
      x: entity.x,
      y: entity.y,
      fuel: entity.fuel,
      outputBuffer: entity.outputBuffer,
    };
  }
  if (entity.type === "burner_inserter") {
    return {
      id: entity.id,
      type: entity.type,
      x: entity.x,
      y: entity.y,
      fuel: entity.fuel,
      cooldown: entity.cooldown,
      direction: entity.direction,
    };
  }
  if (entity.type === "stone_furnace") {
    return {
      id: entity.id,
      type: entity.type,
      x: entity.x,
      y: entity.y,
      fuel: entity.fuel,
      input: entity.input,
      output: entity.output,
      activeRecipe: entity.activeRecipe,
      progress: entity.progress,
    };
  }
  return {
    id: entity.id,
    type: entity.type,
    x: entity.x,
    y: entity.y,
    inventory: entity.inventory,
  };
}

function executeBridgeImmediateAction(action: AgentAction): {
  ok: boolean;
  error?: string;
  value?: unknown;
} {
  if (action.op === "movePlayerTo") {
    return playerApi.movePlayerTo(action.x, action.y);
  }
  if (action.op === "mineResource") {
    const count = Math.max(1, Math.min(5, Math.floor(action.count ?? 1)));
    logActionStart(`mineResource(${action.x},${action.y},${count})`);
    return playerApi.mineResource(action.x, action.y);
  }
  if (action.op === "rotateEntity") {
    logActionStart(`rotateEntity(${action.x},${action.y},${action.direction})`);
    return playerApi.rotateEntity(action.x, action.y, action.direction);
  }
  if (action.op === "placeEntity") {
    return playerApi.placeEntity(
      action.type,
      action.x,
      action.y,
      action.direction
    );
  }
  if (action.op === "removeEntity") {
    logActionStart(`removeEntity(${action.x},${action.y})`);
    const beforeInventory = inventorySnapshot();
    const entity = state.world.entities.get(key(action.x, action.y));
    const removedEntity = entity ? structuredClone(entity) : null;
    const result = playerApi.removeEntity(action.x, action.y);
    const afterInventory = inventorySnapshot();
    return {
      ...result,
      value: {
        removedEntity,
        returnedToInventory: inventoryDelta(beforeInventory, afterInventory),
      },
    };
  }
  if (action.op === "insertItem") {
    logActionStart(
      `insertItem(${action.x},${action.y},${action.item},${action.count})`
    );
    const beforeInventory = inventorySnapshot();
    const beforeEntity =
      state.world.entities.get(key(action.x, action.y)) ?? null;
    const beforeCount = entityItemCount(beforeEntity, action.item);
    const result = playerApi.insertItem(
      action.x,
      action.y,
      action.item,
      action.count
    );
    const afterInventory = inventorySnapshot();
    const afterEntity =
      state.world.entities.get(key(action.x, action.y)) ?? null;
    const afterCount = entityItemCount(afterEntity, action.item);
    const insertedCount = Math.max(
      0,
      (beforeInventory[action.item] ?? 0) - (afterInventory[action.item] ?? 0)
    );
    return {
      ...result,
      value: {
        ...(result.value as Record<string, unknown> | undefined),
        item: action.item,
        requestedCount: action.count,
        insertedCount,
        playerInventoryDelta: inventoryDelta(beforeInventory, afterInventory),
        entityDeltaForItem: afterCount - beforeCount,
        entityBefore: flowEntitySummary(beforeEntity),
        entityAfter: flowEntitySummary(afterEntity),
      },
    };
  }
  if (action.op === "extractItem") {
    logActionStart(
      `extractItem(${action.x},${action.y},${action.item},${action.count})`
    );
    const beforeInventory = inventorySnapshot();
    const beforeEntity =
      state.world.entities.get(key(action.x, action.y)) ?? null;
    const beforeCount = entityItemCount(beforeEntity, action.item);
    const result = playerApi.extractItem(
      action.x,
      action.y,
      action.item,
      action.count
    );
    const afterInventory = inventorySnapshot();
    const afterEntity =
      state.world.entities.get(key(action.x, action.y)) ?? null;
    const afterCount = entityItemCount(afterEntity, action.item);
    const extractedCount = Math.max(
      0,
      (afterInventory[action.item] ?? 0) - (beforeInventory[action.item] ?? 0)
    );
    return {
      ...result,
      value: {
        ...(result.value as Record<string, unknown> | undefined),
        item: action.item,
        requestedCount: action.count,
        extractedCount,
        playerInventoryDelta: inventoryDelta(beforeInventory, afterInventory),
        entityDeltaForItem: afterCount - beforeCount,
        entityBefore: flowEntitySummary(beforeEntity),
        entityAfter: flowEntitySummary(afterEntity),
      },
    };
  }
  return { ok: false, error: "Unknown bridge action op." };
}

function completeBridgeAction(result: AgentBridgeActionResult): void {
  if (!agentRun || !agentRun.activeBridgeAction) return;
  const active = agentRun.activeBridgeAction;
  if (active.submitting) return;
  active.submitting = true;
  recordRunEvent("action_result", {
    action: active.action,
    result,
  });
  void submitBridgeResult(active.requestId, result)
    .then(() => {
      if (!agentRun) return;
      if (agentRun.activeBridgeAction?.requestId === active.requestId) {
        agentRun.activeBridgeAction = null;
      }
    })
    .catch(async (error) => {
      const message =
        error instanceof Error ? error.message : "Unknown bridge submit error";
      recordRunEvent("run_error", { message });
      await stopAgentRun("agent_error", message);
    });
}

function processActiveBridgeAction(): void {
  if (!agentRun || !agentRun.activeBridgeAction) return;
  const active = agentRun.activeBridgeAction;
  if (active.submitting) return;

  if (state.tick >= active.deadlineTick) {
    completeBridgeAction(
      toBridgeActionResult(
        active.tickStart,
        { ok: false, error: "Action timed out before completion." },
        "timeout"
      )
    );
    return;
  }

  const action = active.action;
  if (action.op === "wait") {
    if (active.waitRemainingTicks > 0) {
      active.waitRemainingTicks -= 1;
      return;
    }
    completeBridgeAction(
      toBridgeActionResult(active.tickStart, { ok: true }, "executed_success")
    );
    return;
  }

  if (action.op === "waitForIdle") {
    if (isPlayerBusy()) return;
    const hadAsyncError = Boolean(state.lastPlayerCommandError);
    completeBridgeAction(
      toBridgeActionResult(
        active.tickStart,
        hadAsyncError
          ? { ok: false, error: state.lastPlayerCommandError ?? undefined }
          : { ok: true },
        hadAsyncError ? "executed_failed" : "executed_success"
      )
    );
    return;
  }

  if (action.op === "mineResource") {
    if (!active.started) {
      const initial = executeBridgeImmediateAction(action);
      if (!initial.ok) {
        completeBridgeAction(
          toBridgeActionResult(active.tickStart, initial, "executed_failed")
        );
        return;
      }
      active.started = true;
      return;
    }

    if (isPlayerBusy()) return;

    if (state.lastPlayerCommandError) {
      const delta = mineInventoryDelta(active.mineStartInventory);
      completeBridgeAction(
        toBridgeActionResult(
          active.tickStart,
          {
            ok: false,
            error: state.lastPlayerCommandError,
            value: {
              requestedCount: active.mineRequestedCount,
              completedCount: active.mineCompletedCount,
              item: delta.item,
              countAdded: delta.count,
              addedByItem: delta.added,
            },
          },
          "executed_failed"
        )
      );
      return;
    }

    active.mineCompletedCount += 1;
    if (active.mineCompletedCount >= active.mineRequestedCount) {
      const delta = mineInventoryDelta(active.mineStartInventory);
      completeBridgeAction(
        toBridgeActionResult(
          active.tickStart,
          {
            ok: true,
            value: {
              item: delta.item,
              countAdded: delta.count,
              addedByItem: delta.added,
              requestedCount: active.mineRequestedCount,
              completedCount: active.mineCompletedCount,
            },
          },
          "executed_success"
        )
      );
      return;
    }

    const nextAttempt = executeBridgeImmediateAction(action);
    if (!nextAttempt.ok) {
      const delta = mineInventoryDelta(active.mineStartInventory);
      completeBridgeAction(
        toBridgeActionResult(
          active.tickStart,
          {
            ok: false,
            error: nextAttempt.error,
            value: {
              requestedCount: active.mineRequestedCount,
              completedCount: active.mineCompletedCount,
              item: delta.item,
              countAdded: delta.count,
              addedByItem: delta.added,
            },
          },
          "executed_failed"
        )
      );
    }
    return;
  }

  if (!active.started) {
    const initial = executeBridgeImmediateAction(action);
    if (!initial.ok) {
      completeBridgeAction(
        toBridgeActionResult(active.tickStart, initial, "executed_failed")
      );
      return;
    }
    active.started = true;
    if (!isPlayerBusy()) {
      let value: unknown;
      if (action.op === "placeEntity") {
        value = placedEntityToolValue(action);
      } else if (action.op === "rotateEntity") {
        value = entityStateToolValueAt(action.x, action.y);
      }
      completeBridgeAction(
        toBridgeActionResult(
          active.tickStart,
          { ok: true, value },
          "executed_success"
        )
      );
    }
    return;
  }

  if (!isPlayerBusy()) {
    const hadAsyncError = Boolean(state.lastPlayerCommandError);
    let value: unknown;
    if (!hadAsyncError && action.op === "placeEntity") {
      value = placedEntityToolValue(action);
    }
    if (!hadAsyncError && action.op === "rotateEntity") {
      value = entityStateToolValueAt(action.x, action.y);
    }
    completeBridgeAction(
      toBridgeActionResult(
        active.tickStart,
        hadAsyncError
          ? { ok: false, error: state.lastPlayerCommandError ?? undefined }
          : { ok: true, value },
        hadAsyncError ? "executed_failed" : "executed_success"
      )
    );
  }
}

function executeBridgeRead(
  read: AgentBridgeReadName,
  args: Record<string, unknown>
): AgentBridgeReadResult {
  const withAlerts = (
    result: AgentBridgeReadResult
  ): AgentBridgeReadResult => ({
    ...result,
    alerts: currentAlertsSnapshot(),
  });

  if (read === "getStatus") {
    return withAlerts(playerApi.getStatus());
  }
  if (read === "inspectEntity") {
    return withAlerts(
      playerApi.inspectEntity(Number(args.x ?? 0), Number(args.y ?? 0))
    );
  }
  if (read === "describeArea") {
    return withAlerts(
      playerApi.describeArea(
        Number(args.x ?? 0),
        Number(args.y ?? 0),
        Number(args.w ?? WORLD_SIZE),
        Number(args.h ?? WORLD_SIZE)
      )
    );
  }
  if (read === "getAreaTiles") {
    return withAlerts(
      playerApi.getAreaTiles(
        Number(args.x ?? 0),
        Number(args.y ?? 0),
        Number(args.w ?? WORLD_SIZE),
        Number(args.h ?? WORLD_SIZE)
      )
    );
  }
  if (read === "getEntityPorts") {
    return withAlerts(playerApi.getEntityPorts());
  }
  if (read === "getEntityGraph") {
    return withAlerts(playerApi.getEntityGraph());
  }
  if (read === "getAlerts") {
    const sinceTick = agentRun?.lastAlertTick ?? 0;
    const result = playerApi.getAlerts(sinceTick);
    if (agentRun) {
      agentRun.lastAlertTick = state.tick;
    }
    return withAlerts(result);
  }
  return withAlerts({ ok: true, value: playerApi.getGameState() });
}

async function submitBridgeResult(
  requestId: string,
  result: unknown
): Promise<void> {
  if (!agentRun) return;
  const payload: AgentBridgeSubmitResultRequest = { result };
  const response = await fetch(
    `${AGENT_SERVER_BASE}/api/agent/runs/${agentRun.runId}/bridge/${requestId}/result`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }
  );
  if (!response.ok) {
    const text = await response.text();
    throw new Error(
      `Bridge result submit failed (${response.status}): ${text}`
    );
  }
}

async function pollBridgeRequests(): Promise<void> {
  if (!agentRun || agentRun.bridgePollInFlight) return;
  if (agentRun.activeBridgeAction) return;
  agentRun.bridgePollInFlight = true;
  try {
    const response = await fetch(
      `${AGENT_SERVER_BASE}/api/agent/runs/${agentRun.runId}/bridge/poll?timeoutMs=60000`
    );
    if (!response.ok) {
      const text = await response.text();
      throw new Error(`Bridge poll failed (${response.status}): ${text}`);
    }
    const body = (await response.json()) as AgentBridgePollResponse;
    if (!body.request) return;

    const { requestId, payload } = body.request;
    if (payload.kind === "action") {
      const mineRequestedCount =
        payload.action.op === "mineResource"
          ? Math.max(1, Math.min(5, Math.floor(payload.action.count ?? 1)))
          : 0;
      agentRun.activeBridgeAction = {
        requestId,
        action: payload.action,
        tickStart: state.tick,
        deadlineTick:
          state.tick + Math.max(1, Math.floor(payload.timeoutTicks)),
        waitRemainingTicks:
          payload.action.op === "wait"
            ? Math.max(0, Math.floor(payload.action.ticks))
            : 0,
        started:
          payload.action.op === "waitForIdle" || payload.action.op === "wait",
        submitting: false,
        mineRequestedCount,
        mineCompletedCount: 0,
        mineStartInventory: snapshotMineInventory(),
      };
      return;
    }

    if (payload.kind === "action_batch") {
      const result = playerApi.runActions(payload.actions, {
        maxTicks: Math.max(1, Math.floor(payload.timeoutTicks)),
        stopOnError: true,
      });
      const batchResult = toBridgeBatchResult(result);
      await submitBridgeResult(requestId, batchResult);
      return;
    }

    const readResult = executeBridgeRead(payload.read, payload.args);
    await submitBridgeResult(requestId, readResult);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Unknown bridge poll error";
    recordRunEvent("run_error", { message });
    await stopAgentRun("agent_error", message);
  } finally {
    if (agentRun) {
      agentRun.bridgePollInFlight = false;
    }
  }
}

async function finalizeRunLog(
  stopReason: "success" | "tick_limit" | "agent_error",
  errorMessage?: string
): Promise<void> {
  if (!agentRun) return;

  const run = agentRun;
  const success = stopReason === "success";
  const log: RunLog = {
    meta: {
      runId: run.runId,
      model: run.model,
      objectiveId: AGENT_OBJECTIVE_ID,
      objectiveText: AGENT_OBJECTIVE_TEXT,
      promptVersion: AGENT_PROMPT_VERSION,
      startedAt: run.startedAt,
      endedAt: new Date().toISOString(),
      secondsLimit: run.secondsLimit,
      tickLimit: run.tickLimit,
      snapshotEveryTicks: AGENT_SNAPSHOT_EVERY_TICKS,
    },
    initialState: run.runLog.initialState,
    events: run.runLog.events,
    snapshots: [
      ...run.runLog.snapshots,
      { tick: state.tick, state: playerApi.getGameState() },
    ],
    result: {
      success,
      stopReason,
      finalTick: state.tick,
      productionTotals: { ...state.productionTotals },
      error: errorMessage,
    },
  };

  try {
    const payload: FinalizeAgentRunRequest = { log };
    const response = await fetch(
      `${AGENT_SERVER_BASE}/api/agent/runs/${run.runId}/finalize`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }
    );
    if (!response.ok) {
      const text = await response.text();
      throw new Error(`Finalize failed (${response.status}): ${text}`);
    }
    const out = (await response.json()) as { path?: string };
    agentStatus.textContent = success
      ? `Success. Log: ${out.path ?? "written"}`
      : `Run ended (${stopReason}). Log: ${out.path ?? "written"}`;
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "failed to finalize run log";
    agentStatus.textContent = `Run ended (${stopReason}) but log finalize failed: ${message}`;
  }
}

async function stopAgentRun(
  stopReason: "success" | "tick_limit" | "agent_error",
  errorMessage?: string
): Promise<void> {
  if (!agentRun) return;
  recordRunEvent("run_stopped", { stopReason, error: errorMessage });
  scriptRunning = false;
  await finalizeRunLog(stopReason, errorMessage);
  agentRun = null;
}

async function startAgentRun(): Promise<void> {
  const model = agentModelInput.value.trim();
  const secondsLimit = Number(agentSecondsInput.value);
  if (!model) {
    agentStatus.textContent = "Model is required.";
    return;
  }
  if (!Number.isFinite(secondsLimit) || secondsLimit <= 0) {
    agentStatus.textContent = "Seconds must be a positive number.";
    return;
  }

  if (agentRun) {
    agentStatus.textContent = "Agent run already active.";
    return;
  }

  resetGame();
  setRunning(false);

  const tickLimit = Math.floor(secondsLimit * TICKS_PER_SECOND);
  const payload: CreateAgentRunRequest = {
    model,
    secondsLimit,
    tickLimit,
    objectiveId: AGENT_OBJECTIVE_ID,
    promptVersion: AGENT_PROMPT_VERSION,
  };

  try {
    agentStatus.textContent = "Starting agent run...";
    const response = await fetch(`${AGENT_SERVER_BASE}/api/agent/runs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!response.ok) {
      const text = await response.text();
      throw new Error(`Create run failed (${response.status}): ${text}`);
    }
    const body = (await response.json()) as CreateAgentRunResponse;
    agentRun = {
      runId: body.runId,
      model,
      secondsLimit,
      tickLimit,
      startTick: state.tick,
      startedAt: body.createdAt,
      requestInFlight: false,
      lastAlertTick: 0,
      runLog: {
        events: [],
        snapshots: [{ tick: state.tick, state: playerApi.getGameState() }],
        initialState: playerApi.getGameState(),
      },
      bridgePollInFlight: false,
      activeBridgeAction: null,
    };
    recordRunEvent("run_started", {
      model,
      secondsLimit,
      tickLimit,
      objective: AGENT_OBJECTIVE_TEXT,
    });
    scriptStatus.textContent = "Agent run active.";
    setRunning(true);
    agentStatus.textContent = `Run ${body.runId.slice(0, 8)} started`;
    void requestAgentChunk();
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Unknown start error";
    agentStatus.textContent = message;
    setRunning(false);
    agentRun = null;
  }
}

function executeScriptAction(action: ScriptAction): {
  ok: boolean;
  error?: string;
} {
  if (action.op === "movePlayerTo") {
    return playerApi.movePlayerTo(action.x, action.y);
  }
  if (action.op === "mineResource") {
    const count = Math.max(1, Math.min(5, Math.floor(action.count ?? 1)));
    logActionStart(`mineResource(${action.x},${action.y},${count})`);
    for (let i = 0; i < count; i += 1) {
      const result = playerApi.mineResource(action.x, action.y);
      if (!result.ok) {
        return { ok: false, error: result.error };
      }
    }
    return { ok: true };
  }
  if (action.op === "rotateEntity") {
    logActionStart(`rotateEntity(${action.x},${action.y},${action.direction})`);
    return playerApi.rotateEntity(action.x, action.y, action.direction);
  }
  if (action.op === "placeEntity") {
    return playerApi.placeEntity(
      action.type,
      action.x,
      action.y,
      action.direction
    );
  }
  if (action.op === "removeEntity") {
    logActionStart(`removeEntity(${action.x},${action.y})`);
    const result = playerApi.removeEntity(action.x, action.y);
    return result;
  }
  if (action.op === "insertItem") {
    logActionStart(
      `insertItem(${action.x},${action.y},${action.item},${action.count})`
    );
    const result = playerApi.insertItem(
      action.x,
      action.y,
      action.item,
      action.count
    );
    return result;
  }
  if (action.op === "extractItem") {
    logActionStart(
      `extractItem(${action.x},${action.y},${action.item},${action.count})`
    );
    const result = playerApi.extractItem(
      action.x,
      action.y,
      action.item,
      action.count
    );
    return result;
  }
  if (action.op === "wait") {
    logActionStart(`wait(${action.ticks})`);
    waitTicks = Math.max(0, Math.floor(action.ticks));
    return { ok: true };
  }
  return { ok: false, error: "Unknown action op." };
}

function reasonCodeFromMessage(
  message: string | undefined
): AgentActionReasonCode {
  const text = (message ?? "").toLowerCase();
  if (text.includes("water")) return "water_blocked";
  if (text.includes("occupied")) return "entity_blocked";
  if (text.includes("out of bounds")) return "out_of_bounds";
  if (
    text.includes("could not find walk path") ||
    text.includes("could not find valid build position")
  )
    return "cannot_path";
  if (
    text.includes("insufficient player inventory") ||
    text.includes("missing inventory")
  )
    return "insufficient_inventory";
  if (text.includes("count must be positive")) return "invalid_count";
  if (text.includes("no resource at target tile")) return "invalid_target";
  if (text.includes("no entity at tile")) return "invalid_target";
  if (text.length > 0) return "api_error";
  return "unknown";
}

function processScriptQueue(): void {
  if (!scriptRunning) return;
  if (scriptIndex >= scriptQueue.length) {
    scriptRunning = false;
    scriptStatus.textContent = "Queue complete.";
    return;
  }
  if (waitTicks > 0) {
    waitTicks -= 1;
    return;
  }

  const action = scriptQueue[scriptIndex];
  if (action.op === "waitForIdle") {
    const busy = isPlayerBusy();
    if (busy) {
      scriptStatus.textContent = `Waiting for player (${scriptIndex + 1}/${
        scriptQueue.length
      })`;
      return;
    }
    scriptIndex += 1;
    scriptStatus.textContent = `Running ${scriptIndex}/${scriptQueue.length}`;
    return;
  }

  const result = executeScriptAction(action);
  if (!result.ok) {
    scriptRunning = false;
    scriptStatus.textContent = `Action ${scriptIndex + 1} failed: ${
      result.error ?? "unknown error"
    }`;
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
  if (agentRun) {
    maybeSnapshotRun();
    processActiveBridgeAction();
    recordRunEvent("tick_sample", {
      productionTotals: { ...state.productionTotals },
    });
    const recent = state.productionRecent.iron_plate;
    const windowTicks = Math.max(1, Math.min(recent.length, TICKS_PER_SECOND));
    const productionInWindow = recent
      .slice(-windowTicks)
      .reduce((sum, value) => sum + value, 0);
    const ironPlatesPerSecond =
      (productionInWindow * TICKS_PER_SECOND) / windowTicks;
    if (ironPlatesPerSecond >= 4) {
      void stopAgentRun("success");
      setRunning(false);
      return;
    }
    if (state.tick >= agentRun.tickLimit) {
      void stopAgentRun("tick_limit");
      setRunning(false);
      return;
    }
    void pollBridgeRequests();
    void requestAgentChunk();
  }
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
window.addEventListener("resize", resizeCanvasToViewport);

startBtn.addEventListener("click", () => setRunning(true));
pauseBtn.addEventListener("click", () => setRunning(false));
resetBtn.addEventListener("click", () => {
  if (agentRun) {
    void stopAgentRun("agent_error", "Run reset by user.");
  }
  resetGame();
});
toggleScriptEditorBtn.addEventListener("click", () => {
  const hidden = scriptPanel.classList.toggle("hidden");
  toggleScriptEditorBtn.textContent = hidden
    ? "Script Editor"
    : "Hide Script Editor";
  resizeCanvasToViewport();
});
queueScriptBtn.addEventListener("click", () => {
  if (agentRun) {
    scriptStatus.textContent = "Script queue disabled during agent run.";
    return;
  }
  try {
    const actions = parseScript(scriptInput.value);
    scriptQueue.push(...actions);
    scriptStatus.textContent = `Queued ${actions.length} action(s). Total: ${scriptQueue.length}.`;
  } catch (err) {
    scriptStatus.textContent = `Script parse error: ${(err as Error).message}`;
  }
});
runQueueBtn.addEventListener("click", () => {
  if (agentRun) {
    scriptStatus.textContent = "Manual queue disabled during agent run.";
    return;
  }
  if (scriptQueue.length === 0) {
    scriptStatus.textContent = "Queue is empty.";
    return;
  }
  scriptRunning = true;
  setRunning(true);
  scriptStatus.textContent = `Running ${scriptIndex}/${scriptQueue.length}`;
});
clearQueueBtn.addEventListener("click", () => {
  if (agentRun) {
    scriptStatus.textContent = "Queue clearing disabled during agent run.";
    return;
  }
  scriptQueue = [];
  scriptIndex = 0;
  scriptRunning = false;
  waitTicks = 0;
  scriptStatus.textContent = "Queue cleared.";
});
runAgentBtn.addEventListener("click", () => {
  void startAgentRun();
});

canvas.addEventListener("mousemove", (event) => {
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

canvas.addEventListener("mouseleave", () => {
  hoverTile = null;
  hoverMouse = null;
  entityTooltip.style.display = "none";
});

window.faketorio = {
  movePlayerTo: (x, y) => playerApi.movePlayerTo(x, y),
  mineResource: (x, y) => {
    logActionStart(`mineResource(${x},${y})`);
    return playerApi.mineResource(x, y);
  },
  rotateEntity: (x, y, direction) => {
    logActionStart(`rotateEntity(${x},${y},${direction})`);
    return playerApi.rotateEntity(x, y, direction);
  },
  placeEntity: (type, x, y, direction) =>
    playerApi.placeEntity(type, x, y, direction),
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
  getAreaTiles: (x, y, w, h) => playerApi.getAreaTiles(x, y, w, h),
  getEntityPorts: (filter) => playerApi.getEntityPorts(filter),
  getPortRules: () => playerApi.getPortRules(),
  getEntityGraph: (filter) => playerApi.getEntityGraph(filter),
  getStatus: () => playerApi.getStatus(),
  getGameState: () => playerApi.getGameState(),
  start: () => setRunning(true),
  pause: () => setRunning(false),
  reset: () => resetGame(),
};
