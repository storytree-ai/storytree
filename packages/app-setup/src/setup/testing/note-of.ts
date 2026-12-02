export function noteOf(lines: readonly { check: string; state: string; fix?: string }[], check: string) {
  const line = lines.find((each) => each.check === check);
  return { state: line?.state, fix: line?.fix };
}
