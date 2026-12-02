'use strict';
// In-process Job_Registry: one slot each for 'capture' and 'backtest'. Not persisted.
//   const jobs = createJobRegistry();
//   if (!jobs.start('backtest', {})) -> already running
//   try { ... } finally { jobs.finish('backtest'); }

const NAMES = ['capture', 'backtest'];

function createJobRegistry() {
  const jobs = { capture: null, backtest: null };
  const known = (name) => {
    if (!NAMES.includes(name)) throw new Error(`Unknown job: ${name}`);
  };
  return {
    start(name, info) {
      known(name);
      if (jobs[name]) return false;
      jobs[name] = { startedAt: Date.now(), ...info };
      return true;
    },
    update(name, patch) {
      known(name);
      if (jobs[name]) jobs[name].progress = { ...(jobs[name].progress || {}), ...patch };
    },
    finish(name) {
      known(name);
      jobs[name] = null;
    },
    isRunning(name) {
      known(name);
      return Boolean(jobs[name]);
    },
    snapshot(name) {
      known(name);
      return jobs[name] ? { ...jobs[name], ...(jobs[name].progress ? { progress: { ...jobs[name].progress } } : {}) } : null;
    }
  };
}

module.exports = { createJobRegistry };
