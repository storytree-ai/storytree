import { contractHealth } from "@storytree/contract-health";
import { workRecords } from "@storytree/work-records";

export async function libraryAnswers({ storytree, project, other, openActivityLog }) {
  const names = other === undefined ? [project] : [project, other];
  const libraries = new Map(await Promise.all(names.map(async (name) => [name, await storytree.openProject(name)])));
  const log = await openActivityLog(storytree);
  let current = project;
  const library = (name) => libraries.get(name) ?? libraries.get(project);
  const selection = async () => ({ projects: names, current });
  return {
    answers: {
      projectSelection: selection,
      chooseProject: async (name) => {
        current = name;
        return selection();
      },
      listProjects: async () => names,
      projectTree: (name) => contractHealth(library(name)).projectTree(),
      changesSince: (name, cursor) => library(name).changesSince(cursor),
      linesSince: (name, cursor) => log.since(libraries.has(name) ? name : project, cursor),
      frontCovers: (name, id) => library(name).frontCovers(id),
      relatedNotes: (name, id) => library(name).relatedNotes(id),
      inherited: (name) => library(name).inherited(),
      arcViews: (name) => workRecords(library(name)).arcViews(),
      boardArcs: (name, closed) => workRecords(library(name)).boardArcs(closed),
      closedArcs: (name, window) => workRecords(library(name)).closedArcs(window),
      holds: (name) => workRecords(library(name)).holds(),
      prCutover: (name) => library(name).prCutover(),
      feedbackSetup: async () => ({ offered: true, surfaces: [] }),
    },
    close: () => log.close(),
  };
}

export function snapshotAnswers(kit, snapshot) {
  const { seed, survey } = kit.captureSeed(snapshot);
  let current = seed.projects[0];
  return {
    projectSelection: async () => ({ projects: seed.projects, current }),
    chooseProject: async (name) => ({ projects: seed.projects, current: (current = name) }),
    listProjects: async () => seed.projects,
    projectTree: async () => seed.tree,
    changesSince: async (_, cursor) => (cursor === 0 ? seed.changes : { changes: [], cursor: seed.changes.cursor }),
    linesSince: async (_, cursor) => (cursor === 0 ? seed.lines : { lines: [], cursor: seed.lines.cursor }),
    frontCovers: async (_, id) => seed.covers[id] ?? [],
    ...(survey === undefined ? {} : { codeSurvey: async () => survey }),
  };
}
