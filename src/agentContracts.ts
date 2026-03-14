import type { Direction, EntityType, ItemType, ResourceType } from './core/types';
import type { EntityPortGeometry } from './core/ports';

export type AgentAction =
  | { op: 'movePlayerTo'; x: number; y: number }
  | { op: 'mineResource'; x: number; y: number; count?: number }
  | { op: 'placeEntity'; type: EntityType; x: number; y: number; direction: Direction }
  | { op: 'rotateEntity'; x: number; y: number; direction: Direction }
  | { op: 'removeEntity'; x: number; y: number }
  | { op: 'insertItem'; x: number; y: number; item: ItemType; count: number }
  | { op: 'extractItem'; x: number; y: number; item: ItemType; count: number }
  | { op: 'wait'; ticks: number }
  | { op: 'waitForIdle' };

export type AgentActionStatus = 'executed_success' | 'executed_failed' | 'not_executed';

export type AgentActionReasonCode =
  | 'water_blocked'
  | 'entity_blocked'
  | 'out_of_bounds'
  | 'cannot_path'
  | 'invalid_target'
  | 'invalid_count'
  | 'insufficient_inventory'
  | 'api_error'
  | 'unknown';

export interface AgentActionResult {
  action: AgentAction;
  tick: number;
  status: AgentActionStatus;
  reasonCode?: AgentActionReasonCode;
  message?: string;
  value?: unknown;
  blockedByActionIndex?: number;
}

export interface AreaCluster {
  tiles: number;
  center: { x: number; y: number };
}

export interface ResourceAreaCluster extends AreaCluster {
  type: ResourceType;
  amountPerTile: number;
}

export interface AreaTiles {
  area: { x: number; y: number; w: number; h: number };
  waterAreas: AreaCluster[];
  resourceAreas: ResourceAreaCluster[];
  occupied: Array<{ x: number; y: number; entityId: number; entityType: EntityType }>;
}

export interface AgentRunObservation {
  tick: number;
  tickLimit: number;
  remainingTicks: number;
  objective: string;
  status: unknown;
  entities?: Array<{
    id: number;
    type: EntityType;
    x: number;
    y: number;
    direction: Direction;
    footprint: Array<{ x: number; y: number }>;
    inputPorts: Array<{ x: number; y: number }>;
    outputPorts: Array<{ x: number; y: number }>;
  }>;
  area?: unknown;
  areaTiles?: AreaTiles;
  entityPorts?: {
    entities: Array<{ id: number; type: EntityType; x: number; y: number; dir: Direction; ports: EntityPortGeometry }>;
  };
  portRules?: string[];
  entityGraph?: unknown;
  alerts: unknown[];
  recentActions: Array<{ tick: number; action: string }>;
}

export interface CreateAgentRunRequest {
  model: string;
  secondsLimit: number;
  tickLimit: number;
  objectiveId: 'iron_plate_rate';
  promptVersion: string;
}

export interface CreateAgentRunResponse {
  runId: string;
  createdAt: string;
}

export interface NextAgentChunkRequest {
  observation: AgentRunObservation;
  maxActions: number;
}

export interface NextAgentChunkResponse {
  assistantSummary: string;
  finalOutput: string;
  toolResults: Array<{
    toolName: string | null;
    callId: string | null;
    outputText: string;
    outputJson: unknown | null;
  }>;
}

export type AgentBridgeReadName =
  | 'getStatus'
  | 'inspectEntity'
  | 'describeArea'
  | 'getAreaTiles'
  | 'getEntityPorts'
  | 'getEntityGraph'
  | 'getAlerts'
  | 'getGameState';

export type AgentBridgeRequestPayload =
  | {
      kind: 'action';
      action: AgentAction;
      timeoutTicks: number;
    }
  | {
      kind: 'action_batch';
      actions: AgentAction[];
      timeoutTicks: number;
    }
  | {
      kind: 'read';
      read: AgentBridgeReadName;
      args: Record<string, unknown>;
    };

export interface AgentBridgeRequest {
  requestId: string;
  payload: AgentBridgeRequestPayload;
}

export interface AgentBridgePollResponse {
  request: AgentBridgeRequest | null;
}

export interface AgentBridgeSubmitResultRequest {
  result: unknown;
}

export interface AgentBridgeActionResult {
  ok: boolean;
  status: 'executed_success' | 'executed_failed' | 'timeout';
  tickStart: number;
  tickEnd: number;
  alerts?: unknown[];
  reasonCode?: AgentActionReasonCode;
  message?: string;
  value?: unknown;
}

export interface AgentBridgeBatchResult {
  ok: boolean;
  status: 'executed_success' | 'executed_failed' | 'timeout';
  tickStart: number;
  tickEnd: number;
  alerts?: unknown[];
  reasonCode?: AgentActionReasonCode;
  message?: string;
  value?: unknown;
}

export interface AgentBridgeReadResult {
  ok: boolean;
  alerts?: unknown[];
  value?: unknown;
  error?: string;
}

export interface AgentBridgeActionRequest {
  action: AgentAction;
  timeoutTicks: number;
}

export interface RunLogEvent {
  tick: number;
  type:
    | 'run_started'
    | 'agent_request'
    | 'agent_response'
    | 'action_enqueued'
    | 'action_result'
    | 'tick_sample'
    | 'run_error'
    | 'run_stopped';
  data: unknown;
}

export interface RunLogSnapshot {
  tick: number;
  state: unknown;
}

export interface RunLog {
  meta: {
    runId: string;
    model: string;
    objectiveId: 'iron_plate_rate';
    objectiveText: string;
    promptVersion: string;
    startedAt: string;
    endedAt: string;
    secondsLimit: number;
    tickLimit: number;
    snapshotEveryTicks: number;
  };
  initialState: unknown;
  events: RunLogEvent[];
  snapshots: RunLogSnapshot[];
  result: {
    success: boolean;
    stopReason: 'success' | 'tick_limit' | 'agent_error';
    finalTick: number;
    productionTotals: Record<string, number>;
    error?: string;
  };
}

export interface FinalizeAgentRunRequest {
  log: RunLog;
}

export interface FinalizeAgentRunResponse {
  path: string;
}
