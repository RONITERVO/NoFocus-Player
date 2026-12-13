import type { Scope } from '../host';
import { $, clock, native, status, value } from '../../bridge';

export function setupQueue(scope: Scope, busy: (active: boolean) => void) {
  const { player, signal } = scope;
  const event = scope.click.bind(scope);
  let exporting = false;
  let pcPending = false,
    pcPolling = false,
    pcJobs: any[] = [];
  let pcMutation = false;
  function exportBusy(active: boolean) {
    exporting = active;
    busy(active);
    for (const id of ['pcRefresh', 'queueButton', 'closeQueue']) value(id).disabled = active;
    $('pcCancelTransfer').hidden = !active;
    renderPcJobs();
  }
  native('pcSettings')
    .then(applyPc)
    .catch((error) => {
      if (!signal.aborted) status(error.message, true);
    });
  function applyPc(info: any) {
    if (signal.aborted) return;
    value('exportTarget').value = info.target;
    $('pcInfo').textContent = info.paired
      ? `Paired with ${info.name}. Automatic checks availability before sending.`
      : 'No PC paired. Automatic exports on this phone until you pair one.';
    pcPending = info.pending;
    pcJobs = info.jobs || [];
    $('pcJob').hidden = !pcPending;
    $('queueButton').hidden = !pcPending;
    $('queueButton').textContent = `Queue (${pcJobs.length})`;
    $('pcProgress').textContent =
      `${pcJobs.length} PC export${pcJobs.length === 1 ? '' : 's'}. You can submit another song while the PC works.`;
    renderPcJobs();
  }
  async function refreshPc() {
    applyPc(await native('pcSettings'));
    if (pcPending && !signal.aborted) await checkPc();
  }
  function renderPcJobs() {
    const container = $('pcJobs');
    for (const element of Array.from(container.children) as HTMLElement[])
      if (!pcJobs.some((job) => job.id === element.dataset.jobId)) element.remove();
    $('pcEmpty').hidden = !!pcJobs.length;
    for (const job of pcJobs) {
      let card = Array.from(container.children).find(
        (element) => (element as HTMLElement).dataset.jobId === job.id,
      ) as HTMLElement | undefined;
      if (!card) {
        card = document.createElement('article');
        card.className = 'pc-card';
        card.dataset.jobId = job.id;
        const title = document.createElement('h2'),
          detail = document.createElement('p'),
          buttons = document.createElement('div');
        title.className = 'pc-title';
        detail.className = 'pc-detail';
        buttons.className = 'grid';
        for (const action of ['pcResume', 'pcPause', 'pcDownload', 'pcRemove']) {
          const button = document.createElement('button');
          button.dataset.action = action;
          button.onclick = () => pcAction(action, job.id).catch((error) => status(error.message, true));
          buttons.append(button);
        }
        card.append(title, detail, buttons);
        container.append(card);
      }
      const descriptions: Record<string, string> = {
        unknown: 'Reconnect to check this saved export.',
        missing: 'Upload did not reach the PC, or this export expired. Upload again to retry.',
        uploading: 'Upload paused. Resume when this phone is connected.',
        queued: `Waiting in the PC queue · position ${job.position || 1}.`,
        paused: 'Paused. Resume restarts rendering from the beginning using the uploaded files.',
        rendering:
          `${job.encoder || 'PC'} · ${Math.floor((job.frames / job.total) * 100)}% · ${clock((job.elapsedMs || 0) / 1000)} elapsed` +
          (job.frames > 0
            ? ` · about ${clock(((job.elapsedMs || 0) / 1000 / job.frames) * (job.total - job.frames))} left`
            : ''),
        complete: `Ready to save${job.elapsedMs ? ` · ${clock(job.elapsedMs / 1000)} export time` : ''}.`,
        failed: job.error || 'Export failed. Retry using the uploaded files.',
        cancelled: 'PC export cancelled.',
      };
      card.querySelector('.pc-title')!.textContent = job.title;
      card.querySelector('.pc-detail')!.textContent = descriptions[job.status] || job.status;
      const button = (action: string) =>
        card!.querySelector(`[data-action="${action}"]`) as HTMLButtonElement;
      button('pcResume').hidden = !['unknown', 'missing', 'uploading', 'paused', 'failed'].includes(
        job.status,
      );
      button('pcResume').textContent =
        job.status === 'paused'
          ? 'Resume export'
          : job.status === 'failed'
            ? 'Retry export'
            : 'Resume upload';
      button('pcPause').hidden = !['rendering', 'queued'].includes(job.status);
      button('pcPause').textContent = 'Pause';
      button('pcDownload').hidden = job.status !== 'complete';
      button('pcDownload').textContent = 'Save to phone';
      button('pcDownload').className = 'primary';
      button('pcRemove').textContent = 'Cancel / remove';
      for (const control of Array.from(card.querySelectorAll('button')))
        control.disabled = exporting || pcMutation;
    }
  }
  async function checkPc() {
    if (!player.visible || signal.aborted || pcPolling || !pcPending || exporting || pcMutation) return;
    pcPolling = true;
    try {
      pcJobs = (await native('pcQueue')).jobs;
      if (signal.aborted) return;
      renderPcJobs();
      $('pcConnection').textContent = '';
    } catch (error) {
      if (signal.aborted) return;
      $('pcConnection').textContent =
        `PC unavailable: ${(error as Error).message}. Your queue is saved. Reconnect and check progress.`;
    } finally {
      pcPolling = false;
    }
  }
  async function openQueue() {
    if (exporting) return;
    const { song } = player;
    if (song) await native('pause', { id: song.id });
    player.show('queue');
    status('');
    await refreshPc();
  }
  event('queueButton', openQueue);
  event('openQueue', openQueue);
  event('closeQueue', async () => {
    player.show('library');
    await player.list();
  });
  async function pcAction(action: string, jobId: string) {
    if (exporting || pcMutation) return;
    if (action === 'pcDownload' || action === 'pcResume') return transferPc(action, jobId);
    if (
      action === 'pcRemove' &&
      !confirm('Remove this PC export and its uploaded files? Your song stays in the phone library.')
    )
      return;
    pcMutation = true;
    renderPcJobs();
    try {
      await native(action, { jobId });
      status(
        action === 'pcPause' ? 'PC export paused. Its uploaded files are retained.' : 'PC export removed.',
      );
    } finally {
      pcMutation = false;
      await refreshPc();
    }
  }
  value('exportTarget').addEventListener(
    'change',
    () =>
      native('pcTarget', { target: value('exportTarget').value }).catch((error) =>
        status(error.message, true),
      ),
    { signal },
  );
  event('pairPc', async () => {
    status('Connecting to PC…');
    applyPc(await native('pcPair', { code: value('pairCode').value }));
    value('pairCode').value = '';
    ($('pairOptions') as HTMLDetailsElement).open = false;
    status('PC paired. Automatic export can now use it.');
  });
  event('forgetPc', async () => {
    applyPc(await native('pcForget'));
    status('PC pairing removed.');
  });
  event('pcRefresh', checkPc);
  async function transferPc(action: 'pcResume' | 'pcDownload', jobId: string) {
    if (exporting) return;
    exportBusy(true);
    $('exportProgress').textContent = action === 'pcDownload' ? 'Saving from PC…' : 'Resuming upload…';
    $('cancelExport').textContent = 'Pause transfer';
    $('exportStats').hidden = true;
    try {
      const result = await native(action, { jobId });
      $('exportProgress').textContent =
        action === 'pcDownload'
          ? `Saved ${result.extension.toUpperCase()} in Download/NoFocus.`
          : 'Upload finished. You can leave this screen while the PC renders.';
      status(
        action === 'pcDownload'
          ? `Video saved in Download/NoFocus (${result.extension.toUpperCase()}).`
          : 'Export queued on the paired PC. You can prepare another song.',
      );
    } catch (error) {
      status((error as Error).message, true);
    } finally {
      exportBusy(false);
      await refreshPc();
    }
  }
  event('pcCancelTransfer', async () => {
    await native('cancel');
  });
  let timer = 0;
  const polling = () => {
    clearInterval(timer);
    if (player.visible && (player.panel === 'queue' || player.panel === 'export'))
      timer = window.setInterval(checkPc, 2500);
  };
  window.addEventListener('panelchange', polling, { signal });
  signal.addEventListener('abort', () => clearInterval(timer));

  return { refreshPc, exportBusy };
}
