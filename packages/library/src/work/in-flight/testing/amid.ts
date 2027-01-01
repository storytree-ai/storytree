import { amid as amidInstances } from "../../../testing/amid.js";
import type { WorkInFlight } from "../../index.js";
import type { Instance, Library } from "./pending-changes.js";

export { instances } from "../../../testing/amid.js";

export type Write = (flight: WorkInFlight, instance: Instance) => Promise<unknown>;

export function amid(library: Library, id: string, clear: Write, writes: readonly Write[]): Promise<number> {
  const flying = (write: Write) => (instance: Instance) => write(instance.flight, instance);
  return amidInstances<Instance>(library, id, flying(clear), writes.map(flying));
}
