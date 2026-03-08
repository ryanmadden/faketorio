import type { GameState, TransportBelt } from '../types';
import { directionDelta, inBounds, key } from '../types';
import { getEntityAt } from './helpers';

interface BeltMove {
  from: TransportBelt;
  toX: number;
  toY: number;
}

export function tickBelts(state: GameState, belts: TransportBelt[]): void {
  const moves: BeltMove[] = [];
  const destinations = new Set<string>();

  const ordered = [...belts].sort((a, b) => a.id - b.id);
  for (const belt of ordered) {
    if (belt.item === null) continue;

    const d = directionDelta(belt.direction);
    const nx = belt.x + d.x;
    const ny = belt.y + d.y;

    if (!inBounds(nx, ny)) continue;

    const dst = getEntityAt(state, nx, ny);
    if (!dst) continue;

    if (dst.type === 'transport_belt') {
      if (dst.item !== null) continue;
      const dstKey = key(nx, ny);
      if (destinations.has(dstKey)) continue;
      destinations.add(dstKey);
      moves.push({ from: belt, toX: nx, toY: ny });
      continue;
    }

    // Belts only transfer items to other belts. Moving items into entities
    // requires inserters.
  }

  for (const move of moves) {
    const dest = getEntityAt(state, move.toX, move.toY);
    if (!dest || dest.type !== 'transport_belt') continue;
    if (move.from.item === null || dest.item !== null) continue;
    dest.item = move.from.item;
    move.from.item = null;
  }
}
