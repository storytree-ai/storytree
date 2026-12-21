import { answerRouting } from '../planet/road-worker.js';
import type { CrossRouting } from '../planet/pathways.js';
import type { RoadWorkerAnswer } from '../planet/road-routing.js';

const scope = globalThis as unknown as { WorkerGlobalScope?: unknown; onmessage?: (event: { data: CrossRouting }) => void; postMessage?: (answer: RoadWorkerAnswer) => void };
if (scope.WorkerGlobalScope !== undefined) scope.onmessage = ({ data }) => scope.postMessage!(answerRouting(data));
