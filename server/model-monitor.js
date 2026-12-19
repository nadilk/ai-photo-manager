// Probe metadata only. Never load weights just to update the notification centre.
export function monitorModel(service, name, onChange) {
  let checking;
  let previous;
  let failures = 0;
  let verified;
  let retry;
  let stopped = false;

  async function probe() {
    let problem = null;
    try {
      const entry = (await service.list()).find((item) => item.name === name);
      if (!entry) problem = 'missing';
      else if (!verified || verified !== entry.digest) {
        await service.confirmVision(name);
        verified = entry.digest || true;
      }
    } catch (error) {
      problem = error.code === 'incompatible' ? 'incompatible' : 'unavailable';
    }
    if (stopped) return;
    if (problem === 'unavailable' && ++failures < 2) {
      retry = setTimeout(check, 4500);
      return;
    }
    if (problem !== 'unavailable') failures = 0;
    if (problem) verified = null;
    if (previous !== problem) {
      previous = problem;
      onChange(problem);
    }
  }

  function check() {
    if (stopped) return;
    if (!checking) {
      clearTimeout(retry);
      checking = probe().finally(() => {
        checking = null;
      });
    }
    return checking;
  }
  const interval = setInterval(check, 20000);
  void check();
  return {
    check,
    stop() {
      stopped = true;
      clearInterval(interval);
      clearTimeout(retry);
    },
  };
}
