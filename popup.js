const statusEl = document.getElementById('status');
const startBtn = document.getElementById('startBtn');
const pauseBtn = document.getElementById('pauseBtn');
const cancelBtn = document.getElementById('cancelBtn');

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
  { id: 'lineBreakMin', prop: 'value' },
  { id: 'lineBreakMax', prop: 'value' },
  { id: 'lineBreakFullWords', prop: 'value' },
  { id: 'longEveryMin', prop: 'value' },
  { id: 'longEveryMax', prop: 'value' },
  { id: 'longPauseMin', prop: 'value' },
  { id: 'longPauseMax', prop: 'value' },
  { id: 'punctPauseMin', prop: 'value' },
  { id: 'punctPauseMax', prop: 'value' },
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

// Reads every setting from the panel into one options object
// (used by Start and by Resume, so Resume picks up edited values).
function collectOptions() {
  const accuracy = parseFloat(document.getElementById('accuracy').value) || 95;
  const tolerance = parseFloat(document.getElementById('tolerance').value) || 0;

  const charDelayMin = parseInt(document.getElementById('charDelayMin').value, 10) || 70;
  const charDelayMax = Math.max(charDelayMin, parseInt(document.getElementById('charDelayMax').value, 10) || 120);

  const wordDelayMin = parseInt(document.getElementById('wordDelayMin').value, 10) || 120;
  const wordDelayMax = Math.max(wordDelayMin, parseInt(document.getElementById('wordDelayMax').value, 10) || 200);

  const deletionMode = document.getElementById('deletionMode').value;
  const ctrlBackspaceChance = parseFloat(document.getElementById('ctrlBackspaceChance').value) || 50;
  const keyboardMode = document.getElementById('keyboardMode').value;

  // Break settings (0 is a valid value = pause off, so don't use `|| default`).
  const num = (id, d) => {
    const v = parseFloat(document.getElementById(id).value);
    return Number.isFinite(v) && v >= 0 ? v : d;
  };
  const lineBreakMin = num('lineBreakMin', 0.5);
  const longEveryMin = Math.max(1, Math.round(num('longEveryMin', 25)));
  const longPauseMin = num('longPauseMin', 5);
  const punctPauseMin = num('punctPauseMin', 0.5);
  const breakOptions = {
    lineBreakMin,
    lineBreakMax: Math.max(lineBreakMin, num('lineBreakMax', 3)),
    lineBreakFullWords: Math.max(1, Math.round(num('lineBreakFullWords', 25))),
    longEveryMin,
    longEveryMax: Math.max(longEveryMin, Math.round(num('longEveryMax', 40))),
    longPauseMin,
    longPauseMax: Math.max(longPauseMin, num('longPauseMax', 30)),
    punctPauseMin,
    punctPauseMax: Math.max(punctPauseMin, num('punctPauseMax', 1.2)),
  };

  return {
    accuracy, tolerance,
    charDelayMin, charDelayMax,
    wordDelayMin, wordDelayMax,
    deletionMode, ctrlBackspaceChance, keyboardMode,
    ...breakOptions,
  };
}

startBtn.addEventListener('click', async () => {
  const text = document.getElementById('text').value;
  if (!text) {
    setStatus('Enter some text first.');
    return;
  }

  const options = collectOptions();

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
  setStatus('Typing... (press Pause to change settings mid-run)');

  chrome.tabs.sendMessage(
    tab.id,
    {
      action: 'startTyping',
      text,
      options,
    }
  );

});

// Sends a message to the tab that is actually running; returns the first
// tab's reply that reports ok (the run's own tab, else the active tab).
async function sendToTypingTab(message) {
  const ids = [];
  if (typingTabId != null) ids.push(typingTabId);
  const active = await getActiveTab();
  if (active && active.id != null && !ids.includes(active.id)) ids.push(active.id);
  for (const id of ids) {
    const resp = await new Promise((resolve) => {
      chrome.tabs.sendMessage(id, message, (r) => {
        if (chrome.runtime.lastError) resolve(null); else resolve(r);
      });
    });
    if (resp && resp.ok) { typingTabId = id; return resp; }
  }
  return null;
}

pauseBtn.addEventListener('click', async () => {
  if (liveStatus && liveStatus.paused) {
    saveState();
    const r = await sendToTypingTab({ action: 'resumeTyping', options: collectOptions() });
    setStatus(r ? 'Resumed with the current settings.' : 'Nothing to resume.');
  } else {
    const r = await sendToTypingTab({ action: 'pauseTyping' });
    setStatus(r ? 'Paused — change any settings, then press Resume.' : 'Nothing is running.');
  }
});

cancelBtn.addEventListener('click', async () => {
  await sendToTypingTab({ action: 'stopTyping' });
  setStatus('Cancelled.');
  startBtn.disabled = false;
});


// ---------------------------------------------------------------------
// Paste-from-clipboard button
// ---------------------------------------------------------------------
const pasteBtn = document.getElementById('pasteBtn');
const textEl = document.getElementById('text');

pasteBtn.addEventListener('click', async () => {
  let clip = '';
  try {
    clip = await navigator.clipboard.readText();
  } catch (e) {
    // Fallback: native paste into the textarea
    textEl.focus();
    textEl.select();
    if (document.execCommand('paste')) {
      textEl.dispatchEvent(new Event('input', { bubbles: true }));
      setStatus('Pasted from clipboard.');
    } else {
      setStatus('Could not read the clipboard: ' + (e && e.message ? e.message : e));
    }
    return;
  }
  if (!clip) {
    setStatus('Clipboard is empty.');
    return;
  }
  textEl.value = clip;
  textEl.dispatchEvent(new Event('input', { bubbles: true })); // triggers auto-save
  setStatus('Pasted ' + clip.length + ' characters from the clipboard.');
});

// ---------------------------------------------------------------------
// Working-status lamp: blinks every 500 ms while the page is typing
// ---------------------------------------------------------------------
const lampEl = document.getElementById('lamp');
const lampTextEl = document.getElementById('lampText');
let liveStatus = null;
let lampOn = false;

function loadLiveStatus() {
  chrome.storage.local.get(['humanTyperStatus'], (r) => { liveStatus = r.humanTyperStatus || null; });
}
loadLiveStatus();

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.humanTyperStatus) {
    liveStatus = changes.humanTyperStatus.newValue || null;
    syncPauseControls();
  }
});

function isFresh() {
  return !!(liveStatus && liveStatus.running && (Date.now() - liveStatus.updatedAt) < 3500);
}

// Pause/Resume/Cancel button state follows the live status.
function syncPauseControls() {
  const fresh = isFresh();
  const isPaused = fresh && !!liveStatus.paused;
  pauseBtn.disabled = !fresh;
  pauseBtn.textContent = isPaused ? 'Resume' : 'Pause';
  pauseBtn.classList.toggle('resume', isPaused);
  cancelBtn.hidden = !isPaused;
}

setInterval(() => {
  const fresh = isFresh();
  syncPauseControls();
  if (!fresh) {
    lampOn = false;
    lampEl.className = 'lamp';
    lampTextEl.textContent = 'Idle';
    return;
  }
  if (liveStatus.paused) {
    lampEl.className = 'lamp pause'; // steady amber, no blinking
    lampTextEl.textContent = 'Paused — change settings, then press Resume';
    return;
  }
  lampOn = !lampOn; // the "click" — toggles every 500 ms
  const paused = liveStatus.phase === 'word' || liveStatus.phase === 'line';
  lampEl.className = 'lamp' + (lampOn ? (paused ? ' pause' : ' typing') : '');
  const secs = liveStatus.until ? Math.max(0, Math.ceil((liveStatus.until - Date.now()) / 1000)) : 0;
  const totalTxt = liveStatus.total ? ' (of ' + (liveStatus.total / 1000).toFixed(1) + 's)' : '';
  if (liveStatus.phase === 'word') lampTextEl.textContent = 'Long pause — ' + secs + 's left' + totalTxt;
  else if (liveStatus.phase === 'line') lampTextEl.textContent = 'Line-break wait — ' + secs + 's left' + totalTxt;
  else lampTextEl.textContent = 'Typing…';
}, 500);


// ---------------------------------------------------------------------
// Pause details: word counts + pause lengths
// ---------------------------------------------------------------------
const infoLineEl = document.getElementById('infoLine');
const infoLongEl = document.getElementById('infoLong');
const infoNextEl = document.getElementById('infoNext');

function fmtSec(ms) { return (ms / 1000).toFixed(1) + ' s'; }
function plural(n, word) { return n + ' ' + word + (n === 1 ? '' : 's'); }

function renderPauseInfo() {
  const st = liveStatus || {};
  const inLine = st.running && st.phase === 'line';
  const inLong = st.running && st.phase === 'word';

  infoLineEl.textContent = st.lastLine
    ? 'last sentence ' + plural(st.lastLine.words, 'word') + ' → ' + fmtSec(st.lastLine.ms) + (inLine ? ' (now)' : '')
    : '—';
  infoLongEl.textContent = st.lastLong
    ? 'after ' + plural(st.lastLong.words, 'word') + ' → ' + fmtSec(st.lastLong.ms) + (inLong ? ' (now)' : '')
    : '—';
  if (!st.progress) {
    infoNextEl.textContent = '—';
  } else if (st.progress.done >= st.progress.target) {
    infoNextEl.textContent = st.progress.done + ' / ' + plural(st.progress.target, 'word') +
      ' reached — pausing at the next line break or symbol';
  } else {
    infoNextEl.textContent = st.progress.done + ' / ' + plural(st.progress.target, 'word') +
      ' (in ' + (st.progress.target - st.progress.done) + ')';
  }
}
setInterval(renderPauseInfo, 500);
renderPauseInfo();