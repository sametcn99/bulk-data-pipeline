export function pollImports(
  refresh: (signal: AbortSignal) => Promise<boolean>,
) {
  const controller = new AbortController();
  const { signal } = controller;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function schedule() {
    timer = setTimeout(() => void run(), document.hidden ? 15_000 : 2_000);
  }

  async function run() {
    timer = undefined;
    const active = await refresh(signal);
    if (active && !signal.aborted) schedule();
  }

  function onVisibilityChange() {
    if (timer === undefined) return;
    clearTimeout(timer);
    if (document.hidden) schedule();
    else void run();
  }

  document.addEventListener('visibilitychange', onVisibilityChange);
  void run();

  return () => {
    controller.abort();
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', onVisibilityChange);
  };
}
