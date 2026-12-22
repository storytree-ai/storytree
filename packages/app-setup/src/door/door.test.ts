import assert from "node:assert/strict";
import { test } from "node:test";

import * as bins from "../bins/build.js";
import * as bridge from "../view/bridge.js";
import * as connect from "../connect/index.js";
import * as deliver from "../deliver/index.js";
import * as journeyBridge from "../journey-events/bridge.js";
import * as journeyDeletion from "../journey-events/deletion.js";
import * as journeyFeedback from "../journey-events/feedback.js";
import * as journeyEvents from "../journey-events/index.js";
import * as journeyNamed from "../journey-events/named.js";
import * as journeyRelease from "../journey-events/release.js";
import * as journeyRuntime from "../journey-events/runtime.js";
import * as journeyVerbs from "../journey-events/verbs.js";
import * as journeyView from "../journey-events/view.js";
import * as pipeline from "../pipeline/pipeline.js";
import * as project from "../project/index.js";
import * as setup from "../setup/index.js";
import * as doorBins from "./bins.js";
import * as doorBridge from "./bridge.js";
import * as doorBuildBins from "./build-bins.js";
import * as doorConnect from "./connect.js";
import * as doorDeliver from "./deliver.js";
import * as doorDevHome from "./dev-home.js";
import * as helpActions from "./help-actions.js";
import * as doorIndex from "./index.js";
import * as doorJourneyBridge from "./journey-bridge.js";
import * as doorJourneyDeletion from "./journey-deletion.js";
import * as doorJourneyEvents from "./journey-events.js";
import * as doorJourneyAggregates from "./journey-aggregates.js";
import * as doorJourneyFeedback from "./journey-feedback.js";
import * as doorJourneyNamed from "./journey-named.js";
import * as doorJourneyRelease from "./journey-release.js";
import * as doorJourneyRuntime from "./journey-runtime.js";
import * as doorJourneyVerbs from "./journey-verbs.js";
import * as doorJourneyView from "./journey-view.js";
import * as doorPipeline from "./pipeline.js";
import * as doorProject from "./project.js";
import * as doorSetup from "./setup.js";
import * as doorTools from "./tools.js";
import * as doorVerbs from "./verbs.js";
import * as doorView from "./view.js";

type Module = Record<string, unknown>;

function handsOutExactly(door: Module, names: readonly string[], label: string): void {
  assert.deepEqual(Object.keys(door).sort(), [...names].sort(), label);
}

function handsOutWhatItsTargetDoes(door: Module, target: Module, required: readonly string[], label: string): void {
  assert.deepEqual(Object.keys(door).sort(), Object.keys(target).sort(), `${label} hands out exactly its target's names`);
  for (const name of required) {
    assert.equal(typeof door[name] !== "undefined", true, `${label} hands out ${name}`);
    assert.equal(door[name], target[name], `${label}'s ${name} is its target's`);
  }
}

test("19.2 · the package's entries and programs hand out the help actions and screens, delivery, connection, project and setup-check functions, the journey runtime and its build, each under the names its callers use", () => {
  handsOutExactly(helpActions, ["setupHelpActions"], "door/help-actions");
  assert.equal(typeof helpActions.setupHelpActions, "function");

  handsOutExactly(doorView, ["mountAddProject", "mountDeleteProject", "mountFactory", "mountProjectSentence", "mountRemoveProject", "mountSetupHelp"], "door/view");
  for (const name of Object.keys(doorView)) assert.equal(typeof (doorView as Module)[name], "function", `door/view's ${name} is a function`);

  handsOutExactly(doorVerbs, ["SETUP_FAMILIES"], "door/verbs");
  assert.deepEqual(doorVerbs.SETUP_FAMILIES.map((family) => family.name), ["doctor", "setup", "project", "import", "pipeline"], "door/verbs hands out the doctor, setup, project, import and pipeline families, in that order");

  handsOutExactly(doorTools, ["setupToolParts", "setupTools"], "door/tools");
  const registered = (extension: { registerTools?: (define: (name: string) => void) => void }): string[] => {
    const names: string[] = [];
    extension.registerTools?.((name) => { names.push(name); });
    return names;
  };
  const toolNames = ["take_starter_pack", "move_onto_factory", "import_project", "wire_pipeline"];
  assert.deepEqual(registered(doorTools.setupTools() as never), toolNames, "door/tools' setupTools registers the four setup tools");
  assert.equal(doorTools.setupToolParts.length, 1, "door/tools hands out its one tool part");
  assert.deepEqual(registered(doorTools.setupToolParts[0]!({}) as never), toolNames, "door/tools' tool part registers the same four tools");

  const entry = doorIndex as Module;
  for (const name of ["setupHelpActions", "openFeedbackDraft", "feedbackText", "readShippedLicense", "refreshTools", "finishDelivery", "connectAgents", "agentsOnThisComputer", "setUpProject", "addProject", "projectsOnThisComputer"]) {
    assert.equal(typeof entry[name], "function", `door/index hands out ${name}`);
  }
  assert.equal(entry.setupHelpActions, helpActions.setupHelpActions, "the entry's help actions are door/help-actions's");
  assert.equal(entry.openFeedbackDraft, journeyFeedback.openFeedbackDraft);
  assert.equal(entry.connectAgents, connect.connectAgents);
  assert.equal(entry.finishDelivery, deliver.finishDelivery);
  assert.equal(entry.addProject, project.addProject);

  handsOutWhatItsTargetDoes(doorBridge as Module, bridge as Module, ["AGENT_SEARCH_SECONDS", "FEEDBACK_IDENTITY_OFFERED", "FEEDBACK_IDENTITY_CHANNELS", "SETUP_HELP_CHANNELS"], "door/bridge");
  handsOutWhatItsTargetDoes(doorDeliver as Module, deliver as Module, ["refreshTools", "installCommand", "finishDelivery", "uninstall", "stageRuntime"], "door/deliver");
  handsOutWhatItsTargetDoes(doorConnect as Module, connect as Module, ["connectAgents", "disconnectAgents", "agentsOnThisComputer", "removeConnections", "installedToolServerCommand"], "door/connect");
  handsOutWhatItsTargetDoes(doorProject as Module, project as Module, ["setUpProject", "addProject", "removeProject", "deleteProject", "projectsOnThisComputer", "importProject", "takeStarterPack"], "door/project");
  handsOutWhatItsTargetDoes(doorSetup as Module, setup as Module, ["machineState", "registerHooks", "verifyHooks", "launcherFile", "builtFromMain"], "door/setup");
  handsOutWhatItsTargetDoes(doorPipeline as Module, pipeline as Module, ["SYSTEMS", "workflowFor", "ghProtection", "importFetches"], "door/pipeline");

  handsOutWhatItsTargetDoes(doorJourneyEvents as Module, journeyEvents as Module, ["openJourney", "JOURNEY_CHANNELS"], "door/journey-events");
  handsOutWhatItsTargetDoes(doorJourneyView as Module, journeyView as Module, ["mountJourneySettings", "mountJourneyConsent"], "door/journey-view");
  handsOutWhatItsTargetDoes(doorJourneyBridge as Module, journeyBridge as Module, ["JOURNEY_CHANNELS"], "door/journey-bridge");
  handsOutWhatItsTargetDoes(doorJourneyRuntime as Module, journeyRuntime as Module, ["createJourneyRuntime", "releaseConfiguration", "journeyVersion", "formatJourneyState", "formatDeletionRequest"], "door/journey-runtime");
  handsOutWhatItsTargetDoes(doorJourneyDeletion as Module, journeyDeletion as Module, ["deleteJourneyEvents"], "door/journey-deletion");
  handsOutWhatItsTargetDoes(doorJourneyRelease as Module, journeyRelease as Module, ["journeyDefine"], "door/journey-release");
  handsOutWhatItsTargetDoes(doorJourneyVerbs as Module, journeyVerbs as Module, ["JOURNEY_FAMILIES"], "door/journey-verbs");
  handsOutWhatItsTargetDoes(doorJourneyFeedback as Module, journeyFeedback as Module, ["openFeedbackDraft", "feedbackText", "draftSaid"], "door/journey-feedback");
  handsOutWhatItsTargetDoes(doorJourneyNamed as Module, journeyNamed as Module, ["journeyNamedSurfaces"], "door/journey-named");

  handsOutWhatItsTargetDoes(doorBins as Module, bins as Module, ["buildBins", "buildLauncher", "LAUNCHER_PROGRAM", "ENTRY_BANNER", "PATH_ONLY", "stageNativeProbes", "partsFromList"], "door/bins");
  handsOutExactly(doorBuildBins, [], "door/build-bins, a program that runs nothing when imported");
  handsOutExactly(doorDevHome, [], "door/dev-home, a program that runs nothing when imported");
  handsOutExactly(doorJourneyAggregates, [], "door/journey-aggregates, a program that runs nothing when imported");
});
