const statusEl = document.getElementById('status');
const startBtn = document.getElementById('startBtn');
const stopBtn = document.getElementById('stopBtn');

const STORAGE_KEY = 'humanTyperState';
let typingTabId = null; // tab the current run was started on

// Every field that should be remembered between popup opens, with how to
// read/write its value.
const FIELDS = [
  { id: 'text', prop: 'value' },
  { id: 'keyboardMode', prop: 'value' },
  { id: 'accuracy', prop: 'value' },
  { id: 'tolerance', prop: 'value' },
  { id: 'deletionMode', prop: 'value' },
  { id: 'ctrlBackspaceChance', prop: 'value' },
  { id: 'charDelayMin', prop: 'value' },
  { id: 'charDelayMax', prop: 'value' },
  { id: 'wordDelayMin', prop: 'value' },
  { id: 'wordDelayMax', prop: 'value' },
  { id: 'showButton', prop: 'checked' },
];

function setStatus(msg) {
  statusEl.textContent = msg;
}

const deletionModeEl = document.getElementById('deletionMode');
const mixRowEl = document.getElementById('mixRow');
function syncMixRow() {
  mixRowEl.style.display = deletionModeEl.value === 'mixed' ? 'flex' : 'none';
}
deletionModeEl.addEventListener('change', syncMixRow);
syncMixRow();

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

function saveState() {
  const state = {};
  for (const { id, prop } of FIELDS) {
    const el = document.getElementById(id);
    if (el) state[id] = el[prop];
  }
  chrome.storage.local.set({ [STORAGE_KEY]: state });
}

function loadState() {
  chrome.storage.local.get([STORAGE_KEY], (result) => {
    const state = result[STORAGE_KEY];
    if (!state) return;
    for (const { id, prop } of FIELDS) {
      const el = document.getElementById(id);
      if (el && Object.prototype.hasOwnProperty.call(state, id)) {
        el[prop] = state[id];
      }
    }
    if (typeof syncMixRow === 'function') syncMixRow();
  });
}

// Persist on every change, not just on Start, so settings survive even if
// the popup is closed without clicking Start.
for (const { id } of FIELDS) {
  const el = document.getElementById(id);
  if (el) {
    el.addEventListener('input', saveState);
    el.addEventListener('change', saveState);
  }
}

loadState();
loadLastResult();

// The side panel stays open, so react live when a run finishes.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes.humanTyperLastResult) return;
  const last = changes.humanTyperLastResult.newValue;
  if (last) setStatus(formatResult(last));
  startBtn.disabled = false;
});

function formatResult(response) {
  if (response.error) return 'Last run error: ' + response.error;
  const finishedNote = response.stopped ? ' (stopped early)' : '';
  return (
    `Last run${finishedNote}: ${response.totalWords} word(s) typed.\n` +
    `${response.wordsWithMistake} word(s) were mistyped and self-corrected ` +
    `(${response.correctionAttempts} correction cycle(s): ` +
    `${response.ctrlBackspaceCorrections} via Ctrl+Backspace, ` +
    `${response.backspaceOnlyCorrections} via Backspace-only).\n` +
    `First-attempt accuracy: ${response.firstAttemptAccuracy}% ` +
    `(final text always matches your source exactly).`
  );
}

function loadLastResult() {
  chrome.storage.local.get(['humanTyperLastResult'], (result) => {
    const last = result.humanTyperLastResult;
    if (last) setStatus(formatResult(last));
  });
}

startBtn.addEventListener('click', async () => {
  const text = document.getElementById('text').value;
  if (!text) {
    setStatus('Enter some text first.');
    return;
  }

  const accuracy = parseFloat(document.getElementById('accuracy').value) || 95;
  const tolerance = parseFloat(document.getElementById('tolerance').value) || 0;

  const charDelayMin = parseInt(document.getElementById('charDelayMin').value, 10) || 120;
  const charDelayMax = Math.max(charDelayMin, parseInt(document.getElementById('charDelayMax').value, 10) || 180);

  const wordDelayMin = parseInt(document.getElementById('wordDelayMin').value, 10) || 150;
  const wordDelayMax = Math.max(wordDelayMin, parseInt(document.getElementById('wordDelayMax').value, 10) || 240);

  const deletionMode = document.getElementById('deletionMode').value;
  const ctrlBackspaceChance = parseFloat(document.getElementById('ctrlBackspaceChance').value) || 50;
  const keyboardMode = document.getElementById('keyboardMode').value;

  saveState();

  const tab = await getActiveTab();
  if (!tab || !tab.id) {
    setStatus('No active tab found.');
    return;
  }

  try {
    // Ensure the content script is present in the page.
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ['content.js']
    });
  } catch (e) {
    setStatus('Could not inject into this page: ' + (e && e.message ? e.message : e) +
      '\n(chrome:// pages, the Web Store and the PDF viewer are blocked by Chrome.)');
    return;
  }

  typingTabId = tab.id;
  startBtn.disabled = true;
  setStatus('Typing... (click Stop to cancel)');

  chrome.tabs.sendMessage(
    tab.id,
    {
      action: 'startTyping',
      text,
      options: {
        accuracy, tolerance,
        charDelayMin, charDelayMax,
        wordDelayMin, wordDelayMax,
        deletionMode, ctrlBackspaceChance, keyboardMode,
      }
    }
  );

});

stopBtn.addEventListener('click', async () => {
  let tabId = typingTabId;
  if (tabId == null) {
    const tab = await getActiveTab();
    if (!tab || !tab.id) return;
    tabId = tab.id;
  }
  chrome.tabs.sendMessage(tabId, { action: 'stopTyping' }, () => {
    if (chrome.runtime.lastError) { /* content script not present, ignore */ }
    setStatus('Stopped.');
    startBtn.disabled = false;
  });
});