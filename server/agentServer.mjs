import fs from "node:fs/promises";
import path from "node:path";
import http from "node:http";
import { randomUUID } from "node:crypto";
import { Agent, run, tool } from "@openai/agents";
import { z } from "zod";
import dotenv from "dotenv";

dotenv.config();

const PORT = Number(process.env.AGENT_SERVER_PORT ?? 8787);
const RUNS_DIR = path.resolve(process.cwd(), "runs");
const OBJECTIVE_TEXT = "Produce 4 iron plates per second.";
const PROMPT_VERSION = "v1";

if (!process.env.OPENAI_API_KEY) {
  console.warn(
    "[agent-server] OPENAI_API_KEY is not set. /next calls will fail until it is configured."
  );
}

const runSessions = new Map();

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function withTimeout(promise, timeoutMs, timeoutValue) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(timeoutValue), timeoutMs);
    promise
      .then((value) => {
        clearTimeout(timer);
        resolve(value);
      })
      .catch(() => {
        clearTimeout(timer);
        resolve(timeoutValue);
      });
  });
}

function sendJson(res, code, payload) {
  res.writeHead(code, {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  });
  res.end(JSON.stringify(payload));
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw) return {};
  return JSON.parse(raw);
}

function parseRunId(urlPath) {
  const parts = urlPath.split("/").filter(Boolean);
  if (parts.length < 4) return null;
  return parts[3] ?? null;
}

function parseBridgeRequestId(urlPath) {
  const parts = urlPath.split("/").filter(Boolean);
  if (parts.length < 6) return null;
  return parts[5] ?? null;
}

function enqueueBridgeRequest(session, request) {
  if (session.bridgePollWaiters.length > 0) {
    const waiter = session.bridgePollWaiters.shift();
    if (waiter) {
      waiter(request);
      return;
    }
  }
  session.pendingBridgeRequests.push(request);
}

async function requestBridge(session, payload, timeoutMs) {
  if (session.ended) {
    return { ok: false, error: "run_finalized" };
  }
  const requestId = randomUUID();
  const wait = deferred();
  const request = { requestId, payload };
  session.bridgeResultWaiters.set(requestId, wait.resolve);
  enqueueBridgeRequest(session, request);
  const result = await withTimeout(wait.promise, timeoutMs, {
    ok: false,
    error: "bridge_timeout",
    requestId,
  });
  session.bridgeResultWaiters.delete(requestId);
  return result;
}

function gameRulesPrompt() {
  return [
    "You are an autonomous agent controlling a player in a base-building/automation game.",
    "Use your tools to place entities and supply them with the required resources to automate production and achieve the objective.",
    "Do not wait for user input. You must always act auotonomously until the objective is complete or you receive a 'run_finalized' message.",
    `Your objective: ${OBJECTIVE_TEXT}`,
    "Read tools available: getStatus, inspectEntity, describeArea, getAreaTiles, getEntityPorts, getEntityGraph, getAlerts, getGameState.",
    "Action tools available: movePlayerTo, mineResource, rotateEntity, placeEntity, removeEntity, insertItem, extractItem, wait, waitForIdle.",
    "Action tools execute immediately and block until complete (or timeout).",
    "When you call tools, say what your goal is and what you expect to achieve with the tool call in your reasoning.",
    "World rules:",
    "- The world is a 2D grid of tiles, 100x100 in size.",
    "- (0,0) is the top-left corner. X increases to the right, Y increases downward.",
    "- Tick rate is 10 ticks/second.",
    "- Player movement and placement happen over ticks.",
    "- There are five tile types: empty, water, iron, coal, and stone.",
    "- Coal, iron ore, and stone ore can be mined from resource tiles manually or with burner mining drills.",
    "- The mineResource action can mine 1 to 5 items manually from a resource tile. Each item takes 5 ticks.",
    "- mineResource tool responses report what item(s) were added to inventory and how many.",
    "- Burner mining drills, burner inserters, and stone furnaces require coal as fuel. After you place one of these entites, use insertItem to insert coal to power it. Each coal provides 40 ticks of operation.",
    "- Place burner mining drills on resource tiles and insert coal to automate mining of that resource (1 item per 10 ticks).",
    "- Burner mining drills must have a transport belt or furnace chest on their output port tile to output mined resources.",
    "- Place burner inserters and insert coal to move items onto and off of transport belts and into or out of furnaces.",
    "- Burner inserters will pick up items from transport belts that are in their input port and place them into furnaces in their output port.",
    "- Place stone furnaces and insert coal and iron ore to produce iron plates (1 plate per 10 ticks).",
    "- Transport belts move items along their direction and do not require fuel.",
    "- Place many transport belts on adjacent squares to form chains that will move items longer distances.",
    "- Burner mining drills and stoen furnaces have a 2x2 footprint. Transport belts and inserters have a 1x1 footprint.",
    "- Existing entities and water will block placement of new entities.",
    "- Preferred reads: use getAreaTiles for blocked/resource coordinates, inspectEntity for single-entity internals, getEntityGraph for topology, and getStatus for high-level progress.",
    "- describeArea and getEntityPorts are secondary summary/debug reads; avoid calling them repeatedly.",
    "Tip: Set up a drill, transport belt, inserter, and furnace in a chain to get started mining and smelting.",
    "Tip: Belts cannot output directly into furnaces, but inserters can pick up from belts and place into furnaces.",
  ].join("\n");
}

function safeParseJson(text) {
  if (typeof text !== "string") return null;
  const trimmed = text.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    return null;
  }
}

function extractToolOutputs(runResult) {
  const items = Array.isArray(runResult?.newItems) ? runResult.newItems : [];
  const callNameById = new Map();
  for (const item of items) {
    if (item?.type !== "tool_call_item") continue;
    const raw = item.rawItem;
    if (!raw || raw.type !== "function_call") continue;
    if (typeof raw.callId === "string" && typeof raw.name === "string") {
      callNameById.set(raw.callId, raw.name);
    }
  }

  const outputs = [];
  for (const item of items) {
    if (item?.type !== "tool_call_output_item") continue;
    const raw = item.rawItem;
    if (!raw || raw.type !== "function_call_result") continue;
    const callId = typeof raw.callId === "string" ? raw.callId : null;
    const toolName =
      (typeof raw.name === "string" ? raw.name : null) ??
      (callId ? callNameById.get(callId) : null) ??
      null;
    const textOutput =
      typeof item.output === "string"
        ? item.output
        : raw.output?.type === "text"
        ? raw.output.text
        : JSON.stringify(item.output ?? null);
    outputs.push({
      toolName,
      callId,
      outputText: textOutput,
      outputJson: safeParseJson(textOutput),
    });
  }

  return outputs;
}

function makePlannerTools(observation, session) {
  const readTool = (name, args = {}) =>
    requestBridge(
      session,
      {
        kind: "read",
        read: name,
        args,
      },
      30000
    );

  const actionTimeoutTicks = Math.max(
    20,
    Math.min(
      300,
      Number.isFinite(observation?.remainingTicks)
        ? Math.floor(observation.remainingTicks)
        : 300
    )
  );

  const runAction = async (action) => {
    const result = await requestBridge(
      session,
      {
        kind: "action",
        action,
        timeoutTicks: actionTimeoutTicks,
      },
      Math.max(2000, actionTimeoutTicks * 120)
    );
    return JSON.stringify(result ?? { ok: false, error: "bridge_no_result" });
  };

  return [
    tool({
      name: "getStatus",
      description: "Read latest status from the live game state",
      parameters: z.object({}),
      execute: async () => JSON.stringify(await readTool("getStatus")),
    }),
    tool({
      name: "inspectEntity",
      description:
        "Inspect one entity at tile (x,y), including entity state and ports.",
      parameters: z.object({
        x: z.number().int(),
        y: z.number().int(),
      }),
      execute: async (args) =>
        JSON.stringify(await readTool("inspectEntity", args)),
    }),
    tool({
      name: "describeArea",
      description:
        "Read a compact world area summary (counts only) from live state",
      parameters: z.object({
        x: z.number().int(),
        y: z.number().int(),
        w: z.number().int().positive(),
        h: z.number().int().positive(),
      }),
      execute: async (args) =>
        JSON.stringify(await readTool("describeArea", args)),
    }),
    tool({
      name: "getAreaTiles",
      description: "Read precise blocked/resource coordinates for an area",
      parameters: z.object({
        x: z.number().int(),
        y: z.number().int(),
        w: z.number().int().positive(),
        h: z.number().int().positive(),
      }),
      execute: async (args) =>
        JSON.stringify(await readTool("getAreaTiles", args)),
    }),
    tool({
      name: "getEntityPorts",
      description:
        "Read per-entity footprint/input/output geometry (for IO debugging)",
      parameters: z.object({}),
      execute: async () => JSON.stringify(await readTool("getEntityPorts")),
    }),
    tool({
      name: "getEntityGraph",
      description: "Read current entity graph from live state",
      parameters: z.object({}),
      execute: async () => JSON.stringify(await readTool("getEntityGraph")),
    }),
    tool({
      name: "getAlerts",
      description: "Read recent alerts from live state",
      parameters: z.object({}),
      execute: async () => JSON.stringify(await readTool("getAlerts")),
    }),
    tool({
      name: "getGameState",
      description:
        "Read compact game snapshot (tick/player/inventory/production/queue status)",
      parameters: z.object({}),
      execute: async () => JSON.stringify(await readTool("getGameState")),
    }),
    tool({
      name: "movePlayerTo",
      description: "Move player to a tile and wait for completion",
      parameters: z.object({ x: z.number().int(), y: z.number().int() }),
      execute: async ({ x, y }) => runAction({ op: "movePlayerTo", x, y }),
    }),
    tool({
      name: "mineResource",
      description:
        "Mine resources from a tile and wait for completion. Count must be 1..5.",
      parameters: z.object({
        x: z.number().int(),
        y: z.number().int(),
        count: z.number().int().min(1).max(5).default(1),
      }),
      execute: async ({ x, y, count }) =>
        runAction({ op: "mineResource", x, y, count }),
    }),
    tool({
      name: "placeEntity",
      description:
        "Place an entity and wait for completion. direction is the direction it will output items towards (if applicable).",
      parameters: z.object({
        type: z.enum([
          "stone_furnace",
          "burner_mining_drill",
          "transport_belt",
          "burner_inserter",
          "iron_chest",
        ]),
        x: z.number().int(),
        y: z.number().int(),
        direction: z.enum(["up", "right", "down", "left"]),
      }),
      execute: async (args) => runAction({ op: "placeEntity", ...args }),
    }),
    tool({
      name: "rotateEntity",
      description:
        "Rotate an existing entity at tile (x,y) to a new direction.",
      parameters: z.object({
        x: z.number().int(),
        y: z.number().int(),
        direction: z.enum(["up", "right", "down", "left"]),
      }),
      execute: async (args) => runAction({ op: "rotateEntity", ...args }),
    }),
    tool({
      name: "removeEntity",
      description: "Remove an entity and wait for completion",
      parameters: z.object({ x: z.number().int(), y: z.number().int() }),
      execute: async ({ x, y }) => runAction({ op: "removeEntity", x, y }),
    }),
    tool({
      name: "insertItem",
      description: "Insert item(s) into an entity and wait for completion",
      parameters: z.object({
        x: z.number().int(),
        y: z.number().int(),
        item: z.enum([
          "coal",
          "stone",
          "iron_ore",
          "iron_plate",
          "stone_brick",
        ]),
        count: z.number().int().positive(),
      }),
      execute: async (args) => runAction({ op: "insertItem", ...args }),
    }),
    tool({
      name: "extractItem",
      description: "Extract item(s) from an entity and wait for completion",
      parameters: z.object({
        x: z.number().int(),
        y: z.number().int(),
        item: z.enum([
          "coal",
          "stone",
          "iron_ore",
          "iron_plate",
          "stone_brick",
        ]),
        count: z.number().int().positive(),
      }),
      execute: async (args) => runAction({ op: "extractItem", ...args }),
    }),
    tool({
      name: "wait",
      description: "Advance simulation by N ticks",
      parameters: z.object({ ticks: z.number().int().positive() }),
      execute: async ({ ticks }) => runAction({ op: "wait", ticks }),
    }),
    tool({
      name: "waitForIdle",
      description: "Wait until the player command queue is idle",
      parameters: z.object({}),
      execute: async () => runAction({ op: "waitForIdle" }),
    }),
  ];
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.method === "OPTIONS") {
      sendJson(res, 200, { ok: true });
      return;
    }

    if (req.method === "POST" && req.url === "/api/agent/runs") {
      const body = await readJsonBody(req);
      const model = String(body.model ?? "").trim();
      const secondsLimit = Number(body.secondsLimit ?? 0);
      const tickLimit = Number(body.tickLimit ?? 0);
      if (!model) {
        sendJson(res, 400, { error: "model is required" });
        return;
      }
      if (!Number.isFinite(secondsLimit) || secondsLimit <= 0) {
        sendJson(res, 400, { error: "secondsLimit must be positive" });
        return;
      }
      if (!Number.isFinite(tickLimit) || tickLimit <= 0) {
        sendJson(res, 400, { error: "tickLimit must be positive" });
        return;
      }

      const runId = randomUUID();
      const createdAt = new Date().toISOString();
      runSessions.set(runId, {
        runId,
        model,
        createdAt,
        secondsLimit,
        tickLimit,
        objectiveId: "iron_plate_rate",
        promptVersion: PROMPT_VERSION,
        pendingBridgeRequests: [],
        bridgePollWaiters: [],
        bridgeResultWaiters: new Map(),
        ended: false,
      });
      sendJson(res, 200, { runId, createdAt });
      return;
    }

    if (
      req.method === "POST" &&
      req.url?.startsWith("/api/agent/runs/") &&
      req.url?.endsWith("/next")
    ) {
      if (!process.env.OPENAI_API_KEY) {
        sendJson(res, 500, { error: "OPENAI_API_KEY is missing on server" });
        return;
      }

      const runId = parseRunId(req.url);
      if (!runId || !runSessions.has(runId)) {
        sendJson(res, 404, { error: "unknown run id" });
        return;
      }

      const body = await readJsonBody(req);
      const observation = body.observation ?? {};
      const session = runSessions.get(runId);
      const plannerTools = makePlannerTools(observation, session);

      const agent = new Agent({
        name: "FaketorioPlanner",
        model: session.model,
        instructions: gameRulesPrompt(observation),
        tools: plannerTools,
      });

      const input = [
        `Current tick: ${Number(observation.tick ?? 0)}`,
        `Remaining ticks: ${Number(observation.remainingTicks ?? 0)}`,
        "Current observation JSON follows:",
        JSON.stringify(observation),
      ].join("\n");

      const result = await run(agent, input, { maxTurns: 80 });
      const toolResults = extractToolOutputs(result);
      const finalOutputText =
        typeof result.finalOutput === "string"
          ? result.finalOutput
          : result.finalOutput == null
          ? ""
          : JSON.stringify(result.finalOutput);
      const lastToolOutput =
        toolResults.length > 0
          ? toolResults[toolResults.length - 1].outputText
          : "";

      sendJson(res, 200, {
        assistantSummary: finalOutputText || lastToolOutput,
        finalOutput: finalOutputText,
        toolResults,
      });
      return;
    }

    if (req.method === "GET" && req.url?.startsWith("/api/agent/runs/")) {
      const url = new URL(req.url, "http://localhost");
      if (!url.pathname.endsWith("/bridge/poll")) {
        // fall through
      } else {
        const runId = parseRunId(req.url);
        if (!runId || !runSessions.has(runId)) {
          sendJson(res, 404, { error: "unknown run id" });
          return;
        }
        const session = runSessions.get(runId);
        if (session.pendingBridgeRequests.length > 0) {
          const request = session.pendingBridgeRequests.shift();
          sendJson(res, 200, { request });
          return;
        }

        const timeoutMs = Math.max(
          1000,
          Math.min(30000, Number(url.searchParams.get("timeoutMs") ?? 25000))
        );
        const request = await withTimeout(
          new Promise((resolve) => {
            session.bridgePollWaiters.push(resolve);
          }),
          timeoutMs,
          null
        );
        sendJson(res, 200, { request });
        return;
      }
    }

    if (
      req.method === "POST" &&
      req.url?.startsWith("/api/agent/runs/") &&
      req.url?.includes("/bridge/") &&
      req.url?.endsWith("/result")
    ) {
      const runId = parseRunId(req.url);
      const requestId = parseBridgeRequestId(req.url);
      if (!runId || !runSessions.has(runId) || !requestId) {
        sendJson(res, 404, { error: "unknown run or request id" });
        return;
      }
      const session = runSessions.get(runId);
      const resolver = session.bridgeResultWaiters.get(requestId);
      if (!resolver) {
        sendJson(res, 404, {
          error: "bridge waiter not found or already resolved",
        });
        return;
      }
      const body = await readJsonBody(req);
      resolver(body.result ?? null);
      session.bridgeResultWaiters.delete(requestId);
      sendJson(res, 200, { ok: true });
      return;
    }

    if (
      req.method === "POST" &&
      req.url?.startsWith("/api/agent/runs/") &&
      req.url?.endsWith("/finalize")
    ) {
      const runId = parseRunId(req.url);
      if (!runId || !runSessions.has(runId)) {
        sendJson(res, 404, { error: "unknown run id" });
        return;
      }

      const body = await readJsonBody(req);
      const log = body.log;
      if (!log || typeof log !== "object") {
        sendJson(res, 400, { error: "log payload is required" });
        return;
      }

      await fs.mkdir(RUNS_DIR, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      const outputPath = path.join(RUNS_DIR, `${stamp}-${runId}.json`);
      await fs.writeFile(
        outputPath,
        `${JSON.stringify(log, null, 2)}\n`,
        "utf8"
      );

      for (const resolve of runSessions
        .get(runId)
        .bridgeResultWaiters.values()) {
          resolve({ ok: false, error: "run_finalized" });
      }
      runSessions.delete(runId);
      sendJson(res, 200, { path: outputPath });
      return;
    }

    sendJson(res, 404, { error: "not found" });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Unknown server error";
    sendJson(res, 500, { error: message });
  }
});

server.listen(PORT, () => {
  console.log(`[agent-server] listening on http://localhost:${PORT}`);
});
