export interface StoryStep {
  readonly step: string;
}

let own: readonly StoryStep[] = [];

let handed: readonly StoryStep[] = [];

export function declareOwnSteps(steps: readonly StoryStep[]): () => void {
  const earlier = own;
  own = steps;
  return () => {
    own = earlier;
  };
}

export function handStorySteps(steps: readonly StoryStep[]): void {
  handed = steps;
}

export function handedStorySteps(): readonly StoryStep[] {
  return handed;
}

export function stepsNamed<Step extends StoryStep>(name: Step["step"]): readonly Step[] {
  return [...own, ...handed].filter((one): one is Step => one.step === name);
}
