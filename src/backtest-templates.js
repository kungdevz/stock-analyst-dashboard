// Ready-made strategies for the Backtest page (Requirement 29). Each is a partial Run_Config applied on top of the
// defaults; the user can edit everything afterwards. test/backtest-form-check.mjs checks every template against the
// server's validate().
export const TEMPLATES = [
  {
    id: 'custom',
    name: 'Custom (start from the defaults)',
    description: 'The default settings: buy when the overall health score is 3.5 or more, sell when it falls below 3.0, rebalance every 3 months, one lump sum of 10,000.',
    config: {}
  },
  {
    id: 'quality-hold',
    name: 'Buy quality, hold',
    description: 'Buys financially strong companies and holds them while they stay healthy. Buy when the quality sleeve score is 3.5 or more and the overall health score is at least 3.0; sell when health drops below 2.5. Rebalances every 3 months with equal weights.',
    config: {
      strategy: {
        entry: { all: [{ field: 'sleeve:quality', op: '>=', value: 3.5 }, { field: 'health', op: '>=', value: 3.0 }] },
        exit: { field: 'health', op: '<', value: 2.5 },
        rebalance: { type: 'periodic', unit: 'months', every: 3 },
        weighting: { method: 'equal' }
      }
    }
  },
  {
    id: 'momentum',
    name: 'Momentum rotation',
    description: 'Follows stocks whose prices are rising. Buy when the momentum sleeve score is 3.5 or more; sell when it falls below 2.5. Rebalances every month and gives higher-scoring stocks a bigger weight. More trades means more costs.',
    config: {
      strategy: {
        entry: { field: 'sleeve:momentum', op: '>=', value: 3.5 },
        exit: { field: 'sleeve:momentum', op: '<', value: 2.5 },
        rebalance: { type: 'periodic', unit: 'months', every: 1 },
        weighting: { method: 'score' }
      }
    }
  },
  {
    id: 'watchlist-dca',
    name: 'Monthly DCA into my watchlist',
    description: 'Tests the stocks you starred on the dashboard. Starts with 10,000 and adds 1,000 every month (dollar-cost averaging), buying the healthy ones (health score 3.5 or more) and rebalancing every 3 months.',
    useWatchlist: true,
    config: {
      strategy: { rebalance: { type: 'periodic', unit: 'months', every: 3 } },
      contribution: { plan: 'dca', startingCapital: 10000, amount: 1000, every: { unit: 'months', n: 1 } }
    }
  },
  {
    id: 'event-dip',
    name: 'Buy unusual drops of healthy companies',
    description: 'Buys a stock when its price has fallen by an unusually large amount over 5 days (2.5 times its normal 5-day move or more) while the company is still healthy (health score 3.5 or more). Sells when health falls below 3.0. Trades when the rule changes, not on a calendar. News headlines are not used in a backtest.',
    config: {
      strategy: {
        entry: { all: [{ field: 'event:move5d', op: '<=', value: -2.5 }, { field: 'health', op: '>=', value: 3.5 }] },
        exit: { field: 'health', op: '<', value: 3.0 },
        rebalance: { type: 'signal' }
      }
    }
  }
];
