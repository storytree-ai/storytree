import { routePlanet, type CrossRouting } from './pathways.js';
import type { RoadWorkerAnswer } from './road-routing.js';

export function answerRouting(routing: CrossRouting): RoadWorkerAnswer {
  try {
    return { network: routePlanet(routing) };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}
