// Worked example of how one metric and one category get scored (ROE, hybrid).
// Numbers come from the current catalog thresholds; test/metrics-check.mjs asserts they match the real code.
export const SCORE_EXAMPLE = {
  metric: 'returnOnEquity',
  value: 18,
  thresholds: [5, 10, 15, 20, 25],
  fixedScore: 3.6,
  peers: [5, 8, 10, 12, 14, 15, 16, 20, 22, 25],
  better: 7,
  of: 10,
  share: 0.7,
  peerScore: 4,
  hybridScore: 3.6,
  categoryInputs: [3.6, 4, 2.5, null],
  categoryScore: 3.4,
  grade: 'B',
  rating: 'Hold'
};
