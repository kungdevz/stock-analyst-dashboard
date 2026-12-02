// Help text for the Backtest page (Requirement 29): a one-line hint under each setting and a longer explanation
// with an example behind its ⓘ toggle, plus the "How a backtest works" guide. Plain English, no jargon left
// unexplained. test/backtest-form-check.mjs fails when a form field has no entry here.
export const HELP = {
  'f-template': {
    hint: 'Pick a ready-made strategy to start from, then change anything you like.',
    more: 'A template fills the whole form. Applying one first resets every setting to its default, so nothing from an earlier edit is left behind. After you change a setting, the picker shows "Custom (edited)".'
  },
  'f-market': {
    hint: 'US stocks or Thai (SET) stocks. One run tests one market.',
    more: 'Prices are never converted between currencies, so a run cannot mix markets. US symbols have no suffix (AAPL); Thai symbols end in .BK (PTT.BK). The benchmark index is the S&P 500 for US and TDEX.BK (a SET50 fund, used as a stand-in) for Thai stocks.'
  },
  'f-universe': {
    hint: 'The stocks to test, separated by commas. Leave empty to use every stock with saved statements.',
    more: 'Example: AAPL, MSFT, GOOGL. The strategy can only buy stocks in this list. A stock needs saved financial statements to get a score: star it on the dashboard and run npm run capture. Comparing stocks needs at least 5 of them; 20 or more gives a more reliable result.'
  },
  'f-from': {
    hint: 'First date to test. Leave empty to start as early as the data allows.',
    more: 'The first year of prices is used to warm up the price indicators (1-year momentum), so the first rebalance date is at least 252 trading days after the first price. Statements only exist for about the last 4 years today, so an early start date adds dates without scores.'
  },
  'f-to': {
    hint: 'Last date to test. Leave empty to test up to today.',
    more: 'The end date must be after the start date. Positions still open on the last day are valued at the last close and listed as open trades.'
  },
  'rule-entry': {
    hint: 'Buy a stock when this is true on a rebalance date.',
    more: 'A condition compares a score or a metric with a number, for example "Overall health score >= 3.5". Scores run from 0 to 5. Combine conditions with "All of" (every one must be true), "Any of" (one is enough) or "At least N of". Example: All of [Quality sleeve score >= 3.5, Price momentum (category score) >= 3]. Groups can be nested up to 3 levels. The "Event check" fields look at recent price moves: "5-day unusual move" measures the 5-day price change in multiples of the stock\'s normal 5-day move. Example: "5-day unusual move <= -2.5" means a drop of 2.5 times the normal 5-day move; set your own threshold in the rule. News headlines are not used in a backtest, because there is no dated news history.'
  },
  'rule-exit': {
    hint: 'Sell a stock you hold when this is true on a rebalance date.',
    more: 'Keep a gap between the buy and the sell level (for example buy at 3.5, sell below 3.0). Without a gap, a stock whose score moves a little around one number is bought and sold again and again, and the costs add up. The "Event check" fields work here too (for example "5-day move vs market (%)" or "Volume spike"); news headlines are not used in a backtest.'
  },
  'f-trigger': {
    hint: 'When the strategy looks at the stocks again: on a fixed schedule, or whenever a rule changes.',
    more: 'Periodic: every N months or trading days, counted from the first usable date (not on calendar dates you pick). Signal-driven: checks the rules on every trading day and trades as soon as a buy or sell rule is met, limited by the minimum hold and cooldown in Advanced.'
  },
  'f-every': {
    hint: 'How often to rebalance on a periodic schedule.',
    more: 'Example: every 3 months gives about 4 rebalance dates a year. A result needs at least 4 rebalance dates with scores, and 12 or more for a reliable one. Rebalancing more often adds dates but also trades and costs. The limit is 36 months or 756 trading days.'
  },
  'f-unit': {
    hint: 'Count the schedule in months or in trading days.',
    more: 'Trading days skip weekends and market holidays: about 21 trading days make a month and 252 make a year.'
  },
  'f-mode': {
    hint: 'Whether to resize the holdings on each date, or only trade when a rule changes.',
    more: 'Rebalance to target: on each date, holdings are bought or sold back to their target weights. Signal-only: holdings are only bought or sold when a buy or sell rule fires, and are otherwise left to drift. Auto picks rebalance-to-target for a periodic schedule and signal-only for a signal-driven one.'
  },
  'f-band': {
    hint: 'Skip small trades: leave a position alone while it is close to its target.',
    more: 'This is the no-trade band, from 0 to 1. With 0.2, a position whose target is 10% of the portfolio is not traded while it stays between 8% and 12% (within 20% of the target). This saves costs on tiny adjustments. 0 trades on every difference.'
  },
  'f-minhold': {
    hint: 'Signal-driven trigger only: hold a new position at least this many trading days before it may be sold.',
    more: 'A signal-driven trigger checks the rules every trading day, so without this a small score change could sell a stock days after buying it. Example: 21 trading days is about one month. 0 turns it off. A periodic schedule already spaces the trades out and ignores this.'
  },
  'f-cooldown': {
    hint: 'Signal-driven trigger only: after selling a stock, wait this many trading days before buying it again.',
    more: 'Prevents buying straight back into a stock that was just sold. Example: 21 trading days is about one month. 0 turns it off. A periodic schedule ignores this.'
  },
  'f-weighting': {
    hint: 'How the money is split between the stocks the strategy buys.',
    more: 'Equal: every stock gets the same share. Score: higher-scoring stocks get more. Inverse volatility: calmer stocks get more, so each adds a similar amount of risk. Fixed: you choose the weight of each stock. Every method still respects the maximum position weight.'
  },
  'f-fixed': {
    hint: 'Your own weight for each stock, as SYMBOL=weight.',
    more: 'Example: AAPL=0.2, MSFT=0.1 puts 20% in Apple and 10% in Microsoft when they pass the buy rule; the rest stays in cash. Each stock must be in your stock list, and the weights must add up to 1 or less.'
  },
  'f-volwin': {
    hint: 'How many trading days of prices are used to measure how much a stock moves.',
    more: 'Used only by inverse-volatility weighting. 63 trading days is about 3 months. A longer window gives steadier weights but reacts more slowly.'
  },
  'f-maxpos': {
    hint: 'The most stocks held at the same time (1 to 100).',
    more: 'When more stocks pass the buy rule, the highest-scoring ones are bought. Example: 20 positions with equal weights is 5% each, unless the maximum weight is lower.'
  },
  'f-maxw': {
    hint: 'The largest share of the portfolio one stock may have (above 0, at most 1).',
    more: 'Example: 0.1 caps each stock at 10%. With only 3 stocks passing the buy rule and a 10% cap, 30% is invested and 70% stays in cash, which is intended: money is never forced into the market.'
  },
  'f-lag': {
    hint: 'Trading days between the decision and the trade (1 to 5).',
    more: 'A decision made on a date\'s closing prices cannot trade at that same close. With 1, the trade happens at the next trading day\'s close. This keeps the backtest from using prices it could not have traded at.'
  },
  'f-cash': {
    hint: 'Always keep at least this share of the money in cash (0 to 1).',
    more: 'Example: 0.1 keeps 10% in cash, ready to buy later. Cash earns the risk-free rate you set below (0 by default).'
  },
  'f-cap': {
    hint: 'The most of the money that may be invested at once (above 0, at most 1).',
    more: 'Example: 0.8 invests at most 80% and keeps the rest waiting. Together with the minimum cash this lets you test a strategy that holds money back for later buys. 1 allows full investment.'
  },
  'f-noforce': {
    hint: 'Money that no stock qualifies for stays in cash; it is never forced into the market.',
    more: 'This is always on. When fewer stocks pass the buy rule than there are positions, the unused weight stays in cash until a stock qualifies.'
  },
  'sleeve-rows': {
    hint: 'Assets held at a fixed weight all the time, such as a bond fund (optional).',
    more: 'This is the static sleeve. Example: BND at 0.2 keeps 20% in a US bond fund; the strategy trades the rest. These assets are not scored. They must be in the same market as the stocks, and their weights must add up to 1 or less.'
  },
  'f-plan': {
    hint: 'How money goes in: all at once, a fixed amount regularly, or value averaging.',
    more: 'Lump sum: the starting capital is invested on the first date. DCA (dollar-cost averaging): the same amount is added on a schedule, for example 1,000 every month. Value averaging: each period the amount needed to keep the portfolio on a growing target path is added (more after a fall, less after a rise).'
  },
  'f-capital': {
    hint: 'The money at the start.',
    more: 'Example: 10,000. With DCA or value averaging you can start at 0 and only add money on the schedule. The currency is the market\'s (USD or THB).'
  },
  'f-amount': {
    hint: 'The amount added each period (DCA) or the target growth per period (value averaging).',
    more: 'Example: 1,000 every month. With value averaging, the target value grows by this amount each period and the amount added changes to stay on that path.'
  },
  'f-cn': {
    hint: 'How often money is added: every N days or months.',
    more: 'Example: every 1 month adds money once a month, starting on the first date of the test.'
  },
  'f-cunit': {
    hint: 'Count the money schedule in months or in days.',
    more: 'Months suit a salary-style plan. Days count trading days.'
  },
  'f-allowsell': {
    hint: 'Value averaging only: sell when the portfolio is above its target path.',
    more: 'Off: when the portfolio is ahead of the path, nothing is added that period. On: the extra is sold back to the path, which takes profit but adds trades and costs.'
  },
  'f-rf': {
    hint: 'The yearly return of a safe investment, used in Sharpe and Sortino (0.02 means 2%).',
    more: 'Sharpe and Sortino measure return above this rate per unit of risk. Use a recent Treasury bill or Thai government bill yield. 0 compares with holding cash that earns nothing.'
  },
  'f-comm': {
    hint: 'Broker fee per trade, in basis points (10 = 0.10%).',
    more: 'One basis point is 0.01%. Example: 10 bps on a 1,000 trade costs 1. The result also shows the final value with no costs and with costs doubled, so you can see how sensitive the strategy is to costs.'
  },
  'f-slip': {
    hint: 'Price lost to the bid-ask spread and market impact, in basis points (10 = 0.10%).',
    more: 'Real trades rarely happen exactly at the closing price. Slippage charges this much on every trade. Small or thinly traded stocks often need 20 to 50 bps.'
  },
  'f-oos': {
    hint: 'The share of the latest rebalance dates held back as an out-of-sample test (above 0, below 1).',
    more: 'Example: 0.3 shows the first 70% of dates (in-sample) and the last 30% (out-of-sample) side by side. If you tuned the rules on the in-sample period, the out-of-sample figures show whether the idea still worked on dates it was not tuned on.'
  },
  'f-cov': {
    hint: 'A stock is scored on a date only if at least this share of its metrics has a value.',
    more: 'Example: 0.6 needs 60% of the metrics. Lowering it lets stocks with thin statements get a score, but those scores rest on fewer numbers. Statements only count 75 days after a fiscal year end or 50 days after a quarter end, as they would have been published by then.'
  },
  'f-horizon': {
    hint: 'How far ahead the signal summary measures returns, in trading days.',
    more: 'Used by the signal summary: do stocks with higher scores go on to earn more over the next N trading days? 252 is about one year, 63 about three months.'
  },
  'f-groups': {
    hint: 'How many score groups the signal summary compares (2 or more).',
    more: 'With 5, the stocks are split into fifths by score on each date and the top fifth is compared with the bottom fifth. Needs at least as many stocks as groups.'
  },
  'f-seed': {
    hint: 'A number that makes random parts repeatable. Any whole number.',
    more: 'The confidence ranges (bootstrap) use random sampling. The same seed with the same settings and data gives exactly the same result, so runs can be compared.'
  },
  'f-wf': {
    hint: 'Re-tune the buy threshold on past data, then test it on the next period, step by step.',
    more: 'Walk-forward splits the dates into windows. On each training window it picks the buy-score threshold that worked best, then applies it to the following test window. Only the test windows are reported, which gives a fairer view of a tuned strategy. Needs a long date range.'
  },
  'f-signal': {
    hint: 'Only check whether higher scores went on to earn more; skip the portfolio simulation.',
    more: 'The signal summary shows the rank correlation between scores and later returns (information coefficient) and the gap between the top and bottom score groups. It needs at least 5 stocks.'
  }
};

// "How a backtest works" guide (shown collapsed at the top of the page). Static HTML, no user data.
export const GUIDE_HTML = `
<h3>What a backtest is</h3>
<p>A backtest replays your buy and sell rules on past data to see how they would have behaved. It cannot promise profit: past results do not predict future returns, and this is not investment advice.</p>
<h3>How this backtest works</h3>
<ol>
  <li><strong>Rebalance dates.</strong> On a schedule you choose (for example every 3 months), the strategy looks at every stock in your list.</li>
  <li><strong>Scores from saved statements.</strong> Each stock gets the dashboard's scores (0 to 5) using only the statements that were public on that date: a fiscal year counts 75 days after it ends, a quarter 50 days after it ends.</li>
  <li><strong>Rules decide.</strong> Stocks that pass the buy rule are bought; holdings that hit the sell rule are sold. Weighting, position limits and the cash reserve decide how much goes into each.</li>
  <li><strong>Trades at a later close.</strong> Trades happen 1 or more trading days after the decision, with commission and slippage charged.</li>
  <li><strong>Compared with benchmarks.</strong> The result is shown next to buying and holding the same stocks, and next to the market index.</li>
</ol>
<h3>The data it needs</h3>
<p>Scores need saved financial statements. Star the stocks on the dashboard and run <code>npm run capture</code>. Yahoo provides about 4 fiscal years and 5 quarters, so history is short today and grows as the capture job runs. Prices come from Yahoo, and the first year of prices is used to warm up the momentum indicators. Use <strong>Check data</strong> to see what is saved before you run.</p>
<h3>Reading the result</h3>
<ul>
  <li><strong>Verdict.</strong> OK; Low confidence (an illustration, not evidence: too few dates, trades, stocks or years); or Refused (not enough data for any result, with what to do next).</li>
  <li><strong>Time-weighted return</strong> measures the strategy itself, ignoring when money was added. <strong>Money-weighted return (XIRR)</strong> is what your own money earned, including the timing of DCA deposits.</li>
  <li><strong>Max drawdown</strong> is the largest fall from a peak. <strong>Sharpe</strong> and <strong>Sortino</strong> are return per unit of risk (higher is better; Sortino counts only falls).</li>
  <li><strong>In-sample and out-of-sample</strong> are shown side by side. A strategy that only looks good in-sample was probably fitted to the past.</li>
</ul>
<h3>Limits to keep in mind</h3>
<ul>
  <li>Some inputs are not point-in-time (for example today's sector and share count); the result lists them.</li>
  <li>Your stock list is chosen today, so companies that failed or were delisted are missing (survivorship bias), which flatters results.</li>
  <li>News headlines are not used in a backtest, because Yahoo keeps no dated news history. The Event check fields use prices and volume only.</li>
  <li>Every run you try counts as a trial. The more variations you try, the more likely a good result is luck.</li>
</ul>`;
