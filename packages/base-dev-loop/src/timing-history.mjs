export async function mainTimingHistory({ github, repo, name }) {
  try {
    const { data } = await github.rest.actions.listArtifactsForRepo({ ...repo, name, per_page: 100 });
    const usable = data.artifacts
      .filter((artifact) => artifact.name === name && !artifact.expired && artifact.workflow_run?.head_branch === "main")
      .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
    if (usable.length === 0) {
      return { reason: `No unexpired timing history named ${name} from main, so this run starts from none.` };
    }
    const runId = usable[0].workflow_run.id;
    return { runId, reason: `Test timing history ${name} comes from main's run ${runId}.` };
  } catch (error) {
    return { reason: `Could not list the timing history named ${name} (${error.message}), so this run starts from none.` };
  }
}
