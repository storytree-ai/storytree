import type { Transactions } from "../../../records/index.js";
import { memory as planMemory, postgres as planPostgres, type Backend as PlanBackend, type Instance as PlanInstance } from "../../../testing/instances.js";
import { flightOn, type WorkInFlight } from "../../index.js";

export interface Instance extends PlanInstance {
  readonly flight: WorkInFlight;
}

export interface Library extends Instance {
  readonly transactions: Transactions;
  another(): Promise<Instance>;
  cleanup(): Promise<void>;
}

export interface Backend {
  readonly label: string;
  open(): Promise<Library>;
}

const flying = (instance: PlanInstance): Instance => ({ work: instance.work, records: instance.records, flight: flightOn(instance.records, instance.work) });

const withFlight = (backend: PlanBackend): Backend => ({
  label: backend.label,
  async open() {
    const library = await backend.open();
    return { ...flying(library), transactions: library.transactions, another: async () => flying(await library.another()), cleanup: () => library.cleanup() };
  },
});

export const memory: Backend = withFlight(planMemory);

export const postgres: Backend = withFlight(planPostgres);

export const ARC = { title: "Launch v1", intent: "Ship sign-up", endState: "Visitors can sign up" };
export const WORK = { title: "Email form", objective: "Build the form", body: "Form, then its checks." };
