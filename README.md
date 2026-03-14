# Faketorio

Minimal fake Factorio-style sandbox written in TypeScript for automated play experiments.

## What It Includes

- Fixed `50x50` world.
- Tile types: `dirt`, `water`.
- Fixed resource patches: coal, stone, iron.
- Entities:
  - `stone_furnace`
  - `burner_mining_drill`
  - `transport_belt` (single speed, overground only)
  - `burner_inserter`
  - `iron_chest`
  - `stone_furnace` and `burner_mining_drill` use a `2x2` footprint.
- Simplified burner fuel model (coal only).
- Browser canvas renderer with very simple visuals.
- Programmatic player API exposed on `window.faketorio`.
- Built-in queued script runner in the browser UI (JSON actions).
- Map view auto-scales to nearly full browser width.
- Always-visible inventory and production panel to the right of the map.
- Player walks at 1 tile per tick for movement/build commands.
- Building is limited to a 10-tile place radius around the player.
- Coordinates are y-up: (0,0) is bottom-left, y increases upward.

## Quick Start

```bash
npm install
npm run dev
npm run dev:agent
```

Open the URL from Vite, then use browser devtools console to control the simulation.
The world starts empty (no pre-placed machines). Player starts with `5` iron chests.

Create a `.env` file (excluded from git) with:

```bash
OPENAI_API_KEY=...
AGENT_SERVER_PORT=8787
```

## Script Runner

Use the script panel to queue JSON actions, then click `Run Queue`.
One action is executed per simulation tick.

Example:

```json
[
  { "op": "placeEntity", "type": "burner_mining_drill", "x": 28, "y": 28, "direction": "right" },
  { "op": "insertItem", "x": 28, "y": 28, "item": "coal", "count": 10 },
  { "op": "wait", "ticks": 20 },
  { "op": "placeEntity", "type": "transport_belt", "x": 29, "y": 28, "direction": "right" }
]
```

Supported `op` values:
- `movePlayerTo`
- `mineResource`
- `placeEntity`
- `removeEntity`
- `insertItem`
- `extractItem`
- `wait`
- `waitForIdle`

## Agent Runner (OpenAI Agents SDK)

- Use the Agent controls in the UI to set:
  - OpenAI model id (free text)
  - Time limit in seconds (`tickLimit = seconds * 10`)
- Click `Run Agent` to auto-reset and start a run.
- The browser simulation remains authoritative; the sidecar planner server (`npm run dev:agent`) returns action chunks.
- Success condition is currently fixed to:
  - `productionTotals.iron_plate >= 10`
- Agent planning now uses a finish-plan barrier:
  - action tools queue actions
  - `finish_plan` blocks until queued actions execute in the browser
  - `finish_plan` tool response includes structured same-chunk outcomes (`executed_success`, `executed_failed`, `not_executed` + reason/message)
- Spatial planning uses:
  - `getAreaTiles(x, y, w, h)` for precise water/occupied/resource coordinates
- Each run writes one structured JSON log file to `runs/`, including:
  - metadata and objective
  - initial state
  - event timeline
  - periodic snapshots (every 50 ticks)
  - final result/stop reason

## API

All methods return `{ ok: boolean, error?: string }` (some return `value`).

- `faketorio.movePlayerTo(x, y)`
- `faketorio.mineResource(x, y)`
- `faketorio.placeEntity(type, x, y, direction)`
- `faketorio.removeEntity(x, y)`
- `faketorio.insertItem(x, y, item, count)`
- `faketorio.extractItem(x, y, item, count)`
- `faketorio.step(ticks)`
- `faketorio.runActions(actions, { maxTicks?, stopOnError? })`
- `faketorio.getAlerts(sinceTick)`
- `faketorio.describeArea(x, y, w, h)`
- `faketorio.getAreaTiles(x, y, w, h)`
- `faketorio.getEntityPorts(filter?)`
- `faketorio.getPortRules()`
- `faketorio.getEntityGraph(filter?)`
- `faketorio.getStatus()`
- `faketorio.getGameState()`
- `faketorio.start()`
- `faketorio.pause()`
- `faketorio.reset()`

`type` is one of:
- `'stone_furnace'`
- `'burner_mining_drill'`
- `'transport_belt'`
- `'burner_inserter'`
- `'iron_chest'`

`direction` is one of:
- `'up'`, `'right'`, `'down'`, `'left'`

## Notes on Simplifications

- Player movement is queued and path-walked at 1 tile/tick.
- `placeEntity` is queued and executes only when player reaches a valid tile within build radius.
- No splitters, no underground belts, no electric systems.
- Belts hold one item per tile.
- Inserters instantly transfer one item per cooldown cycle.
- Furnace recipes are only:
  - `iron_ore -> iron_plate`
  - `stone -> stone_brick`

## Files

- `src/core/` simulation state + logic
- `src/core/api/playerApi.ts` control API
- `src/render/canvasRenderer.ts` renderer
- `src/main.ts` app bootstrap + script runner
