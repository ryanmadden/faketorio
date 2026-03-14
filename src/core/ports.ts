import type { Direction, Entity, EntityType, Position } from './types';
import { directionDelta, occupiedTiles, oppositeDirection } from './types';

export interface EntityPortGeometry {
  footprintTiles: Position[];
  outputPorts: Position[];
  inputPorts: Position[];
}

function drillOutputPort(x: number, y: number, direction: Direction): Position {
  // 2x2 drill output mapping anchored at bottom-left tile.
  if (direction === 'up') return { x: x + 1, y: y + 2 };
  if (direction === 'right') return { x: x + 2, y: y + 1 };
  if (direction === 'down') return { x, y: y - 1 };
  return { x: x - 1, y };
}

function frontPort(x: number, y: number, direction: Direction): Position {
  const d = directionDelta(direction);
  return { x: x + d.x, y: y + d.y };
}

function backPort(x: number, y: number, direction: Direction): Position {
  const d = directionDelta(oppositeDirection(direction));
  return { x: x + d.x, y: y + d.y };
}

export function getEntityPortGeometry(
  type: EntityType,
  x: number,
  y: number,
  direction: Direction,
): EntityPortGeometry {
  const footprintTiles = occupiedTiles(type, x, y);

  if (type === 'burner_mining_drill') {
    return {
      footprintTiles,
      outputPorts: [drillOutputPort(x, y, direction)],
      inputPorts: [],
    };
  }

  if (type === 'burner_inserter') {
    return {
      footprintTiles,
      outputPorts: [backPort(x, y, direction)],
      inputPorts: [frontPort(x, y, direction)],
    };
  }

  if (type === 'transport_belt') {
    return {
      footprintTiles,
      outputPorts: [frontPort(x, y, direction)],
      inputPorts: [{ x, y }],
    };
  }

  return {
    footprintTiles,
    outputPorts: [],
    inputPorts: [],
  };
}

export function getEntityPorts(entity: Entity): EntityPortGeometry {
  return getEntityPortGeometry(entity.type, entity.x, entity.y, entity.direction);
}

export function defaultPortRulesText(): string[] {
  return [
    'burner_mining_drill (2x2): output port is outside the footprint and depends on direction.',
    'burner_mining_drill up -> (x+1,y+2), right -> (x+2,y+1), down -> (x,y-1), left -> (x-1,y).',
    'burner_inserter (1x1): input from front tile, output to back tile.',
    'transport_belt (1x1): input is on the belt tile itself, output is the front tile.',
  ];
}
