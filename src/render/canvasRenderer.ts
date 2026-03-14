import type { Entity, GameState } from '../core/types';
import { WORLD_SIZE, directionDelta, entitySize, oppositeDirection } from '../core/types';
import { getEntityPorts } from '../core/ports';

function worldToScreenY(y: number): number {
  return WORLD_SIZE - 1 - y;
}

function worldToScreenRectY(y: number, height: number): number {
  return WORLD_SIZE - 1 - (y + height - 1);
}

function worldToScreenDy(dy: number): number {
  return -dy;
}

function fillCell(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  cellSize: number,
  color: string,
): void {
  const screenY = worldToScreenY(y);
  ctx.fillStyle = color;
  ctx.fillRect(x * cellSize, screenY * cellSize, cellSize, cellSize);
}

function drawDirectionMark(
  ctx: CanvasRenderingContext2D,
  entity: Entity,
  cellSize: number,
  color: string,
  directionOverride?: Entity['direction'],
): void {
  const cx = entity.x * cellSize + cellSize / 2;
  const cy = worldToScreenY(entity.y) * cellSize + cellSize / 2;
  const d = directionDelta(directionOverride ?? entity.direction);
  const screenDy = worldToScreenDy(d.y);
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(1, cellSize * 0.12);
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.lineTo(cx + d.x * cellSize * 0.35, cy + screenDy * cellSize * 0.35);
  ctx.stroke();
}

function drawDrillOutputMarker(
  ctx: CanvasRenderingContext2D,
  entity: Extract<Entity, { type: 'burner_mining_drill' }>,
  cellSize: number,
  color: string,
): void {
  const d = directionDelta(entity.direction);
  const outputPort = getEntityPorts(entity).outputPorts[0] ?? {
    x: entity.x,
    y: entity.y,
  };
  const markerX = outputPort.x - d.x;
  const markerY = outputPort.y - d.y;
  const screenDy = worldToScreenDy(d.y);
  const cx = markerX * cellSize + cellSize / 2;
  const cy = worldToScreenY(markerY) * cellSize + cellSize / 2;
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(1, cellSize * 0.12);
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.lineTo(cx + d.x * cellSize * 0.45, cy + screenDy * cellSize * 0.45);
  ctx.stroke();
}

function drawNoFuelMarker(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
): void {
  const markerSize = Math.max(3, Math.min(width, height) * 0.25);
  ctx.fillStyle = '#d94a4a';
  ctx.fillRect(x + width - markerSize - 1, y + 1, markerSize, markerSize);
}

function drawEntity(
  ctx: CanvasRenderingContext2D,
  entity: Entity,
  cellSize: number,
  tick: number,
): void {
  const size = entitySize(entity.type);
  const entityW = cellSize * size.width;
  const entityH = cellSize * size.height;

  if (entity.type === 'transport_belt') {
    fillCell(ctx, entity.x, entity.y, cellSize, '#8b7f50');
    drawDirectionMark(ctx, entity, cellSize, '#1f1a0f');
    if (entity.item) {
      const itemSize = cellSize * 0.5;
      ctx.fillStyle = itemColor(entity.item);
      const screenY = worldToScreenY(entity.y) * cellSize;
      ctx.fillRect(entity.x * cellSize + cellSize * 0.25, screenY + cellSize * 0.25, itemSize, itemSize);
    }
    return;
  }

  if (entity.type === 'burner_mining_drill') {
    ctx.fillStyle = '#5e6b2f';
    const screenY = worldToScreenRectY(entity.y, size.height);
    ctx.fillRect(entity.x * cellSize, screenY * cellSize, entityW, entityH);
    drawDrillOutputMarker(ctx, entity, cellSize, '#0f1306');
    if (entity.fuel === 0 && entity.fuelRemaining === 0) {
      drawNoFuelMarker(ctx, entity.x * cellSize, screenY * cellSize, entityW, entityH);
    }
    if (entity.outputBuffer) {
      const itemSize = cellSize * 0.4;
      ctx.fillStyle = itemColor(entity.outputBuffer);
      ctx.fillRect(entity.x * cellSize + cellSize * 0.1, screenY * cellSize + cellSize * 0.1, itemSize, itemSize);
    }
    return;
  }

  if (entity.type === 'stone_furnace') {
    ctx.fillStyle = '#6f6f6f';
    const screenY = worldToScreenRectY(entity.y, size.height);
    ctx.fillRect(entity.x * cellSize, screenY * cellSize, entityW, entityH);
    if (entity.fuel === 0 && entity.fuelRemaining === 0) {
      drawNoFuelMarker(ctx, entity.x * cellSize, screenY * cellSize, entityW, entityH);
    }
    if (entity.activeRecipe) {
      const hotSize = Math.min(entityW, entityH) * 0.4;
      ctx.fillStyle = '#f8b35d';
      ctx.fillRect(entity.x * cellSize + entityW * 0.3, screenY * cellSize + entityH * 0.3, hotSize, hotSize);
    }
    return;
  }

  if (entity.type === 'iron_chest') {
    fillCell(ctx, entity.x, entity.y, cellSize, '#4f5966');
    return;
  }

  fillCell(ctx, entity.x, entity.y, cellSize, '#8a4d27');
  const shouldFlip =
    entity.type === 'burner_inserter' &&
    entity.lastInsertTick !== null &&
    tick - entity.lastInsertTick >= 0 &&
    tick - entity.lastInsertTick <= 2;
  drawDirectionMark(
    ctx,
    entity,
    cellSize,
    '#2e1608',
    shouldFlip ? oppositeDirection(entity.direction) : undefined,
  );
  if (entity.type === 'burner_inserter' && entity.fuel === 0 && entity.fuelRemaining === 0) {
    const screenY = worldToScreenRectY(entity.y, 1);
    drawNoFuelMarker(ctx, entity.x * cellSize, screenY * cellSize, cellSize, cellSize);
  }
}

function itemColor(item: string): string {
  if (item === 'coal') return '#232323';
  if (item === 'iron_ore') return '#8d6a58';
  if (item === 'stone') return '#aaaaaa';
  if (item === 'iron_plate') return '#c8c8cd';
  return '#d0b090';
}

export class CanvasRenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;

    const maybeCtx = this.canvas.getContext('2d');
    if (!maybeCtx) {
      throw new Error('Unable to get canvas context.');
    }

    this.ctx = maybeCtx;
  }

  resize(cssSize: number): void {
    const dpr = window.devicePixelRatio || 1;
    this.canvas.style.width = `${cssSize}px`;
    this.canvas.style.height = `${cssSize}px`;
    this.canvas.width = Math.max(1, Math.floor(cssSize * dpr));
    this.canvas.height = Math.max(1, Math.floor(cssSize * dpr));
  }

  render(state: GameState): void {
    const ctx = this.ctx;
    const cellSize = this.canvas.width / WORLD_SIZE;
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);

    for (let y = 0; y < WORLD_SIZE; y += 1) {
      for (let x = 0; x < WORLD_SIZE; x += 1) {
        fillCell(ctx, x, y, cellSize, state.world.tiles[y][x] === 'water' ? '#355f7a' : '#3c4e2f');
        const node = state.world.resources[y][x];
        if (!node || node.amount <= 0) continue;

        if (node.type === 'coal') fillCell(ctx, x, y, cellSize, '#1d1d1d');
        if (node.type === 'stone') fillCell(ctx, x, y, cellSize, '#b8a27e');
        if (node.type === 'iron') fillCell(ctx, x, y, cellSize, '#7e8893');
      }
    }

    const seen = new Set<number>();
    for (const entity of state.world.entities.values()) {
      if (seen.has(entity.id)) continue;
      seen.add(entity.id);
      drawEntity(ctx, entity, cellSize, state.tick);
    }

    ctx.fillStyle = '#ffe36e';
    const playerInset = cellSize * 0.12;
    ctx.fillRect(
      state.player.x * cellSize + playerInset,
      worldToScreenY(state.player.y) * cellSize + playerInset,
      cellSize - playerInset * 2,
      cellSize - playerInset * 2,
    );
  }
}
