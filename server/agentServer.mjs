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
const OBJECTIVE_TEXT =
  "Produce at least 4 iron plates per second (5s rolling average).";
const PROMPT_VERSION = "v1";
const RUN_END_GRACE_MS = 2 * 60 * 1000;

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

function endSession(session) {
  if (session.ended) return;
  session.ended = true;
  session.endedAt = Date.now();
  for (const resolve of session.bridgeResultWaiters.values()) {
    resolve({ ok: false, error: "run_finalized" });
  }
  session.bridgeResultWaiters.clear();
  session.pendingBridgeRequests = [];
  for (const resolve of session.bridgePollWaiters) {
    resolve(null);
  }
  session.bridgePollWaiters = [];
  if (!session.cleanupTimer) {
    session.cleanupTimer = setTimeout(() => {
      runSessions.delete(session.runId);
    }, RUN_END_GRACE_MS);
  }
}

function gameRulesPrompt() {
  return [
    "You are an autonomous agent controlling a player in a base-building/automation game.",
    "Place entities and supply them with the required resources to automate production and achieve the objective.",
    "While you can manually mine resources and insert items, efficient production can only be achieved by scaling with automation using entities.",
    "Do not wait for user input or ask the user questions (your messages are not visible to anyone). You must always act auotonomously until the objective is complete.",
    "The only stop signals are when you receive a 'run_finalized' message or a 'bridge_timeout' message.",
    `Your objective: ${OBJECTIVE_TEXT}`,
    "Tools available: runActions, wait, waitForIdle, getAreaTiles, getGameStatus, inspectEntity, getEntityGraph.",
    "Use runActions to execute batches of actions in sequence. Use the other tools to learn about the world state and debug your factory.",
    "Use getAreaTiles for blocked/resource coordinates, inspectEntity for single-entity internals, getEntityGraph for topology, and getGameStatus for high-level progress.",
    "When you call tools, say what your goal is and what you expect to achieve with the tool call in your reasoning.",
    "World rules:",
    "- The world is a 2D grid of tiles, 50x50 in size.",
    "- (0,0) is the bottom-left corner. X increases to the right, Y increases upward.",
    "- Tick rate is 10 ticks/second.",
    "- There are five tile types: empty, water, iron, coal, and stone.",
    "- Coal, iron ore, and stone ore can be mined from resource tiles manually or with burner mining drills.",
    "- Burner mining drills produce one resource every 12 ticks and consume one coal every 40 ticks while active.",
    "- The mineResource action can mine 1 to 5 items manually from a resource tile. Each item takes 5 ticks.",
    "- mineResource tool responses report what item(s) were added to inventory and how many.",
    "- Burner mining drills, burner inserters, and stone furnaces require coal as fuel. After you place one of these entites, use insertItem to insert coal to power it. Each coal provides 40 ticks of operation.",
    "- Burner mining drills will output mined resources onto a transport belt, a stone furnace, or an iron chest on their output port tile.",
    "- Place burner inserters and insert coal to move items between belts, drills, furnaces, and chests.",
    "- Burner inserters can insert items from any side; there is no specific 'input port' for drills, furances, or chests.",
    "- Burner inserters pick up from their input port (the tile in the inserter's direction) and place into their output port (the opposite tile).",
    "- Place stone furnaces and insert coal and iron ore to produce iron plates (1 plate per 10 ticks).",
    "- Transport belts move items along their direction and do not require fuel.",
    "- Place many transport belts on adjacent squares to form chains that will move items longer distances.",
    "- Transport belts cannot insert items into drills, furnaces, or chests directly. Use burner inserters to move items between belts and entities.",
    "- Burner mining drills and stone furnaces have a 2x2 footprint (i.e. a single drill occupies four tiles). Transport belts and inserters have a 1x1 footprint.",
    "- Existing entities and water will block placement of new entities.",
    "Entity placement examples:",
    "- Effective: drill outputs directly into furnace",
    "  - Drill at (12,26) facing right",
    "  - Furance at (14,26) facing up",
    "- Effective: drill outputs onto belt, belt feeds into furnace",
    "  - Drill at (15,15) facing up",
    "  - Belt at (16,17) facing up",
    "  - Belt at (16,18) facing up",
    "  - Inserter at (16,19) facing down",
    "  - Furnace at (16,20) facing up",
    "- Useless: drill outputs onto belt, but no inserter to move items into furnace",
    "  - Drill at (12,26) facing right",
    "  - Belt at (14,26) facing right",
    "  - Furnace at (15,26) facing up",
    "- Useless: inserter is facing backwards and cannot pick up items from belt",
    "  - Drill at (25,30) facing left",
    "  - Belt at (24,30) facing left",
    "  - Belt at (23,30) facing left",
    "  - Inserter at (22,30) facing left",
    "  - Furnace at (20,30) facing up",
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
      Math.max(90000, actionTimeoutTicks * 120)
    );
    return JSON.stringify(result ?? { ok: false, error: "bridge_no_result" });
  };

  const runBatch = async (actions) => {
    const result = await requestBridge(
      session,
      {
        kind: "action_batch",
        actions,
        timeoutTicks: actionTimeoutTicks,
      },
      Math.max(90000, actionTimeoutTicks * 120)
    );
    return JSON.stringify(result ?? { ok: false, error: "bridge_no_result" });
  };

  const runRead = async (read, args) => {
    const result = await requestBridge(
      session,
      {
        kind: "read",
        read,
        args,
      },
      60000
    );
    return JSON.stringify(result ?? { ok: false, error: "bridge_no_result" });
  };

  const actionSchema = z.discriminatedUnion("op", [
    z.object({
      op: z.literal("mineResource"),
      x: z.number().int(),
      y: z.number().int(),
      count: z.number().int().min(1).max(5),
    }),
    z.object({
      op: z.literal("placeEntity"),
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
    z.object({
      op: z.literal("rotateEntity"),
      x: z.number().int(),
      y: z.number().int(),
      direction: z.enum(["up", "right", "down", "left"]),
    }),
    z.object({
      op: z.literal("removeEntity"),
      x: z.number().int(),
      y: z.number().int(),
    }),
    z.object({
      op: z.literal("insertItem"),
      x: z.number().int(),
      y: z.number().int(),
      item: z.enum(["coal", "stone", "iron_ore", "iron_plate", "stone_brick"]),
      count: z.number().int().positive(),
    }),
    z.object({
      op: z.literal("extractItem"),
      x: z.number().int(),
      y: z.number().int(),
      item: z.enum(["coal", "stone", "iron_ore", "iron_plate", "stone_brick"]),
      count: z.number().int().positive(),
    }),
  ]);

  return [
    tool({
      name: "runActions",
      description:
        "Execute a batch of gameplay actions sequentially. wait/waitForIdle are not allowed here.",
      parameters: z.object({
        actions: z.array(actionSchema).min(1),
      }),
      execute: async ({ actions }) => runBatch(actions),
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
    tool({
      name: "getAreaTiles",
      description:
        "Read water/resource/occupied tile clusters within an area rectangle.",
      parameters: z.object({
        x: z.number().int(),
        y: z.number().int(),
        w: z.number().int(),
        h: z.number().int(),
      }),
      execute: async ({ x, y, w, h }) =>
        runRead("getAreaTiles", { x, y, w, h }),
    }),
    tool({
      name: "getGameStatus",
      description: "Read high-level status for the current run.",
      parameters: z.object({}),
      execute: async () => runRead("getStatus", {}),
    }),
    tool({
      name: "inspectEntity",
      description: "Read a single entity's internal state by tile position.",
      parameters: z.object({
        x: z.number().int(),
        y: z.number().int(),
      }),
      execute: async ({ x, y }) => runRead("inspectEntity", { x, y }),
    }),
    tool({
      name: "getEntityGraph",
      description: "Read the entity connection graph.",
      parameters: z.object({}),
      execute: async () => runRead("getEntityGraph", {}),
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
        endedAt: null,
        cleanupTimer: null,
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
      if (session.ended) {
        sendJson(res, 409, { error: "run_finalized" });
        return;
      }
      const plannerTools = makePlannerTools(observation, session);

      const agent = new Agent({
        name: "FaketorioPlanner",
        model: session.model,
        modelSettings: {
          reasoning: { effort: "low" },
          text: { verbosity: "low" },
        },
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
        if (session.ended) {
          sendJson(res, 200, { request: null, ended: true });
          return;
        }
        if (session.pendingBridgeRequests.length > 0) {
          const request = session.pendingBridgeRequests.shift();
          sendJson(res, 200, { request });
          return;
        }

        const timeoutMs = Math.max(
          1000,
          Math.min(90000, Number(url.searchParams.get("timeoutMs") ?? 90000))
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
      endSession(runSessions.get(runId));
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
