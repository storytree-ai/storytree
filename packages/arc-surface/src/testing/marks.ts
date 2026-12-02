import type { ClaimMarks } from "../view/render.js";

export const stubMarks: ClaimMarks = {
  sessionColour: (session) => `colour:${session}`,
  quietColour: (colour, q) => `${colour}/quiet-${q}`,
  pennantOutline: (k, q) => [[0, 0], [10 * k * (1 - 0.6 * q), 1], [0, 2]],
};
