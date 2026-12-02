const copyButton = document.querySelector('#copy-launch');
const copyLabel = document.querySelector('#copy-label');
const copyStatus = document.querySelector('#copy-status');
const command = document.querySelector('#launch-command');
const manualCopy = document.querySelector('#manual-copy');
let resetLabel;
copyButton.hidden = false;

copyButton.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(command.value);
    copyLabel.textContent = 'Command copied';
    copyStatus.textContent = 'Launch command copied. Paste it into your terminal.';
    manualCopy.hidden = true;
    clearTimeout(resetLabel);
    resetLabel = setTimeout(() => { copyLabel.textContent = 'Copy launch command'; }, 2400);
  } catch {
    manualCopy.hidden = false;
    command.focus();
    command.select();
    copyStatus.textContent = 'Select and copy the launch command below.';
  }
});

const demoLink = document.querySelector('#open-demo');
const dialog = document.querySelector('#demo-dialog');
const video = document.querySelector('#demo-video');

if (typeof dialog.showModal === 'function') {
  demoLink.addEventListener('click', (event) => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    dialog.showModal();
    video.play().catch(() => { /* Native controls remain available for manual playback. */ });
  });
  dialog.addEventListener('click', (event) => {
    if (event.target !== dialog) return;
    const bounds = dialog.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX > bounds.right ||
        event.clientY < bounds.top || event.clientY > bounds.bottom) dialog.close();
  });
  dialog.addEventListener('close', () => {
    video.pause();
    demoLink.focus();
  });
}
