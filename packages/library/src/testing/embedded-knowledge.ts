import assert from "node:assert/strict";

import { connect, LIBRARY_SCHEMA } from "../project/index.js";
import { handedStoryKinds, MemoryTransactions, SchemaRecords, withStoryKinds } from "../records/index.js";
import { useStoryKinds, type StoryRecordKind } from "../index.js";
import { Knowledge, MemoryVectors, type Embedder, type EmbedderSource } from "../knowledge/index.js";
import { dropTestDatabases, testServerUrl, uniqueProjectName } from "./pg.js";
import { withLibrary } from "./with-library.js";

const MEANINGS: Record<string, string> = { email: "mail", mailer: "mail", mail: "mail", sender: "mail", ship: "ship", deploy: "ship", deploys: "ship", release: "ship" };
const WIDTH = 4096;

const AXES = new Map<string, number>();

function axisOf(meaning: string): number {
  let axis = AXES.get(meaning);
  if (axis === undefined) {
    axis = AXES.size;
    assert.ok(axis < WIDTH, `the fake embedder has room for ${WIDTH} meanings`);
    AXES.set(meaning, axis);
  }
  return axis;
}

export function fakeEmbedder(): Embedder & { embedded: string[] } {
  const embedded: string[] = [];
  return {
    model: "fake",
    embedded,
    async embed(texts) {
      embedded.push(...texts);
      return texts.map((text) => {
        const vector = new Float32Array(WIDTH);
        for (const word of text.toLowerCase().replace(/\b[a-z]+_[0-9a-f]{12}\b/g, " ").match(/[a-z]+/g) ?? []) {
          vector[axisOf(MEANINGS[word] ?? word)]! += 1;
        }
        const length = Math.hypot(...vector) || 1;
        return vector.map((value) => value / length);
      });
    },
  };
}

export interface Opened {
  readonly knowledge: Knowledge;
  readonly records: SchemaRecords;
  reopen(embedder: EmbedderSource): Promise<Knowledge>;
  cleanup(): Promise<void>;
}

export interface Backend {
  readonly label: string;
  open(embedder: EmbedderSource): Promise<Opened>;
}

export const memory: Backend = {
  label: "memory",
  async open(embedder) {
    const records = new SchemaRecords(new MemoryTransactions(), withStoryKinds(LIBRARY_SCHEMA, handedStoryKinds()));
    const vectors = new MemoryVectors();
    return {
      knowledge: new Knowledge(records, undefined, { embedder, vectors }),
      records,
      reopen: async (again) => new Knowledge(records, undefined, { embedder: again, vectors }),
      cleanup: async () => {},
    };
  },
};

export const postgres: Backend = {
  label: "postgres",
  async open(embedder) {
    const name = uniqueProjectName();
    const servers = [await connect({ url: testServerUrl() }, { embedder })];
    const cleanup = async (): Promise<void> => {
      try {
        for (const server of servers) await server.close();
      } finally {
        await dropTestDatabases([`storytree_${name}`]);
      }
    };
    try {
      const project = await servers[0]!.openProject(name);
      return {
        knowledge: project.knowledge,
        records: project.records,
        async reopen(again) {
          const server = await connect({ url: testServerUrl() }, { embedder: again });
          servers.push(server);
          return (await server.openProject(name)).knowledge;
        },
        cleanup,
      };
    } catch (error) {
      await cleanup();
      throw error;
    }
  },
};

export async function withEmbedder(backend: Backend, body: (embedder: ReturnType<typeof fakeEmbedder>, opened: Opened) => Promise<void>, kinds: readonly StoryRecordKind[] = []): Promise<void> {
  const embedder = fakeEmbedder();
  const undo = useStoryKinds(kinds);
  try {
    await withLibrary({ open: () => backend.open(async () => embedder) }, (opened) => body(embedder, opened));
  } finally {
    undo();
  }
}
