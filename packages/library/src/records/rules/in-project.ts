export function inProject(project?: string): string {
  return project === undefined ? "" : ` in project ${JSON.stringify(project)}`;
}
