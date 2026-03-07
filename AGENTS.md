# Repository Guidelines

## Project Structure & Module Organization
- `src/main.ts`: Browser app entrypoint, UI wiring, script queue handling, HUD/panel updates.
- `src/core/types.ts`: Shared domain types and constants (`WORLD_SIZE`, entities, items, commands).
- `src/core/worldGen.ts`, `src/core/state.ts`: Initial world and game state creation.
- `src/core/sim/`: Tick-based simulation systems (`player`, `drill`, `furnace`, `inserter`, `belt`, `tick`).
- `src/core/api/playerApi.ts`: Programmatic control surface exposed via `window.faketorio`.
- `src/render/canvasRenderer.ts`: Minimal canvas renderer and visual indicators.
- `index.html`: App shell, controls, script textarea, side panel layout.
- `dist/`: Build output (generated; do not edit manually).

## Build, Test, and Development Commands
- `npm install`: Install dependencies.
- `npm run dev`: Start Vite dev server for local development.
- `npm run build`: Type-check (`tsc`) and produce production bundle in `dist/`.
- `npm run preview`: Serve the built app locally for smoke testing.

Example flow:
```bash
npm install
npm run dev
```

## Coding Style & Naming Conventions
- Language: TypeScript with strict compiler settings.
- Indentation: 2 spaces; use semicolons and single quotes to match existing code.
- Naming:
  - `camelCase` for variables/functions (`tickPlayer`, `createPlayerApi`).
  - `PascalCase` for interfaces/types (`GameState`, `BurnerMiningDrill`).
  - File names are lowercase and purpose-based (`furnace.ts`, `player.ts`).
- Keep systems small and focused; prefer extending `src/core/sim/` modules over adding logic to `main.ts`.

## Testing Guidelines
- No test framework is configured yet.
- Minimum validation for changes: run `npm run build` and manually verify behavior in `npm run dev`.
- When adding tests, prefer `vitest` and place files under `src/**/__tests__/*.test.ts`.

## Commit & Pull Request Guidelines
- Use clear, imperative commit messages (e.g., `Add chest hover tooltip details`).
- Keep commits scoped to one concern (simulation, rendering, or API).
- PRs should include:
  - Summary of behavior changes.
  - Affected files/modules.
  - Verification steps (`npm run build`, manual scenarios).
  - Screenshots/GIFs for visible UI/rendering changes.

## Architecture Notes
- Simulation is deterministic and tick-driven (`TICKS_PER_SECOND`).
- API calls may enqueue player actions; placement is constrained by movement and place radius.
