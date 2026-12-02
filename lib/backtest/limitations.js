// Non_Point_In_Time_List: inputs that carry look-ahead or selection bias, plus the fixed limits every
// result states (Requirements 5, 8.6, 9.9 and 12). Dynamic notes (universe size, sample size, trial
// count) are built by the helper functions below.
'use strict';
const Non_Point_In_Time_List = Object.freeze([
  'Yahoo returns restated statement values, not the figures first published.',
  "Sector, industry and peer membership are today's, not those of the Decision_Date.",
  'Yahoo analyst estimates, forward P/E and PEG are not available for past dates and so are left out of past scores.',
  "The Universe contains today's listed companies and so excludes companies delisted or acquired during the period (survivorship bias).",
  'Yahoo split-adjusted historical prices combined with as-reported per-share figures can distort per-share metrics around share splits.',
  "The score thresholds were hand-chosen on recent data, so a test over that period is in-sample in the sense of the dashboard's own tuning.",
  'The 75-day (annual) and 50-day (quarterly) publish lags are assumptions; actual filing dates can be later.',
  'Fundamentals history grows only as the quarterly-history capture accumulates: 10 years of annual history around 2032 and 40 quarters around 2035.',
  'News headlines are not used in a backtest, because Yahoo keeps no dated news history.',
  'Liquidity, market impact, taxes, dividend withholding and trading halts are not modelled.',
  'Fractional shares are assumed; share lots (for example the Thai 100-share board lot) and minimum tick sizes are not modelled.'
]);

const Result_Notes = Object.freeze({
  proxyIndex: 'TDEX.BK is a SET50 index fund used as a proxy for the Thai market, because Yahoo returns no daily history for the SET index itself.',
  outOfSample: 'The Out_Of_Sample_Segment is out of sample in time only, because the score thresholds were hand-chosen on recent data.'
});

const survivorNote = (n) => `The Universe of ${n} symbol${n === 1 ? '' : 's'} is made of today's survivors.`;
const sampleSizeNote = ({ decisionDates, symbols, trades }) => `Sample size: ${decisionDates} Decision_Dates, ${symbols} symbols, ${trades} Trades.`;
const trialCountNote = (n) => (n > 1 ? `You have tested ${n} configurations on this data; the best one is likely to look better than it will perform` : null);

module.exports = { Non_Point_In_Time_List, Result_Notes, survivorNote, sampleSizeNote, trialCountNote };
