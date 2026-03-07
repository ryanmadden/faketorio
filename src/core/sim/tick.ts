import type {
  BurnerInserter,
  BurnerMiningDrill,
  GameState,
  StoneFurnace,
  TransportBelt,
} from '../types';
import { tickBelts } from './belt';
import { tickDrill } from './drill';
import { tickFurnace } from './furnace';
import { tickInserter } from './inserter';
import { tickPlayer } from './player';

export function tick(state: GameState): void {
  const beforeProduction = { ...state.productionTotals };
  state.tick += 1;
  tickPlayer(state);

  const drills: BurnerMiningDrill[] = [];
  const furnaces: StoneFurnace[] = [];
  const inserters: BurnerInserter[] = [];
  const belts: TransportBelt[] = [];

  const seen = new Set<number>();
  for (const entity of state.world.entities.values()) {
    if (seen.has(entity.id)) continue;
    seen.add(entity.id);
    if (entity.type === 'burner_mining_drill') drills.push(entity);
    else if (entity.type === 'stone_furnace') furnaces.push(entity);
    else if (entity.type === 'burner_inserter') inserters.push(entity);
    else if (entity.type === 'transport_belt') belts.push(entity);
  }

  for (const drill of drills) tickDrill(state, drill);
  for (const inserter of inserters) tickInserter(state, inserter);
  for (const furnace of furnaces) tickFurnace(state, furnace);
  tickBelts(state, belts);

  const items: Array<keyof typeof state.productionTotals> = ['coal', 'stone', 'iron_ore', 'iron_plate', 'stone_brick'];
  for (const item of items) {
    const delta = state.productionTotals[item] - beforeProduction[item];
    const arr = state.productionRecent[item];
    arr.push(delta);
    if (arr.length > 50) arr.shift();
  }
}
