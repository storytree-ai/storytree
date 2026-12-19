const MEDIANS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "open-app-fresh": { "settled-p50": "measure_60530e1819ef" },
  "open-app-kept": { "settled-p50": "measure_2287fd8b5b89" },
  "whole-map": { "settled-p50": "measure_3f8db480f417", "response-p50": "measure_efb7f8d24d15" },
  "open-most-island": { "settled-p50": "measure_d0e811871569", "response-p50": "measure_c3092eb8627d" },
  "open-part-after-arc": { "settled-p50": "measure_6ad7427a1e63", "response-p50": "measure_e5e1760245a6" },
};

export const LAG_MEASURE_READERS = [
  ...Object.entries(MEDIANS).flatMap(([action, quantities]) =>
    Object.entries(quantities).map(([quantity, measure]) => ({ measure, version: 1, recordedBy: "lag box", action, quantity })),
  ),
  { measure: "measure_cdaf8fa436e3", version: 1, recordedBy: "lag box", quantity: "stutter" },
];
