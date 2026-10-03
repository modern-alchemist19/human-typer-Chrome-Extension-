// Human Typing Emulator — content script
// Types character-by-character into the focused field. Words are typed,
// checked against the source, and — if wrong — corrected either by
// Ctrl+Backspace (delete whole word, retype) or plain Backspace (delete
// back to the mistake, retype only the tail), before moving on.

(() => {
  if (window.__humanTyperInstalled) {
    // Already installed in this page (e.g. popup re-injected); just reuse it.
    return;
  }
  window.__humanTyperInstalled = true;

  // --- QWERTY physical-adjacency map. Each key maps to keys that sit
  // directly beside/above/below it on a standard US keyboard. Spanish
  // accented letters/ñ are included too (used only when "Spanish (Latin
  // America)" keyboard mode is selected — see transliterateForKeyboard
  // below for the alternative US-keyboard fallback behavior). For accented
  // vowels, the realistic "typo" is simply dropping the accent, which is
  // the single most common mistake Spanish typists make. ---
  const ADJACENCY = {
    q: ['w', 'a'],
    w: ['q', 'e', 'a', 's'],
    e: ['w', 'r', 's', 'd'],
    r: ['e', 't', 'd', 'f'],
    t: ['r', 'y', 'f', 'g'],
    y: ['t', 'u', 'g', 'h'],
    u: ['y', 'i', 'h', 'j'],
    i: ['u', 'o', 'j', 'k'],
    o: ['i', 'p', 'k', 'l'],
    p: ['o', 'l'],
    a: ['q', 'w', 's', 'z'],
    s: ['a', 'w', 'e', 'd', 'z', 'x'],
    d: ['s', 'e', 'r', 'f', 'x', 'c'],
    f: ['d', 'r', 't', 'g', 'c', 'v'],
    g: ['f', 't', 'y', 'h', 'v', 'b'],
    h: ['g', 'y', 'u', 'j', 'b', 'n'],
    j: ['h', 'u', 'i', 'k', 'n', 'm'],
    k: ['j', 'i', 'o', 'l', 'm'],
    l: ['k', 'o', 'p', 'ñ'],
    z: ['a', 's', 'x'],
    x: ['z', 's', 'd', 'c'],
    c: ['x', 'd', 'f', 'v'],
    v: ['c', 'f', 'g', 'b'],
    b: ['v', 'g', 'h', 'n'],
    n: ['b', 'h', 'j', 'm'],
    m: ['n', 'j', 'k'],
    // number row: adjacent digits only, keeps things simple & safe
    '1': ['2'], '2': ['1', '3'], '3': ['2', '4'], '4': ['3', '5'],
    '5': ['4', '6'], '6': ['5', '7'], '7': ['6', '8'], '8': ['7', '9'],
    '9': ['8', '0'], '0': ['9'],
    // Spanish additions (only reachable when accents are kept in the text)
    'ñ': ['l', 'p', 'm'],
    'á': ['a'], 'é': ['e'], 'í': ['i'], 'ó': ['o'], 'ú': ['u'], 'ü': ['u'],
  };

  // Characters that don't exist on a standard US keyboard, mapped to the
  // nearest plain-keyboard equivalent. Used when "US keyboard" mode is on,
  // so Mexican Spanish text still types cleanly on a US layout — dropping
  // accents and the inverted ¿ / ¡ marks, which is exactly what most people
  // do in practice when typing Spanish on a US keyboard.
  const US_KEYBOARD_FALLBACK = {
    'á': 'a', 'é': 'e', 'í': 'i', 'ó': 'o', 'ú': 'u', 'ü': 'u', 'ñ': 'n',
    'Á': 'A', 'É': 'E', 'Í': 'I', 'Ó': 'O', 'Ú': 'U', 'Ü': 'U', 'Ñ': 'N',
    '¿': '', '¡': '',
    // small general safety net for other non-keyboard punctuation
    '“': '"', '”': '"', '‘': "'", '’': "'", '—': '-', '–': '-', '…': '...',
  };

  function transliterateForKeyboard(text) {
    let out = '';
    for (const ch of text) {
      out += Object.prototype.hasOwnProperty.call(US_KEYBOARD_FALLBACK, ch)
        ? US_KEYBOARD_FALLBACK[ch]
        : ch;
    }
    return out;
  }

  let stopRequested = false;

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function randInt(min, max) {
    return Math.floor(Math.random() * (max - min + 1)) + min;
  }

  // Given a word, returns { word, index } for a version with exactly one
  // character swapped for a physically-adjacent QWERTY key (case
  // preserved), where `index` is the position of the swapped character —
  // needed so backspace-only correction knows exactly how far back to go.
  // Returns null if the word has no adjacency-eligible characters.
  function typoWord(word) {
    const chars = word.split('');
    const eligible = [];
    for (let i = 0; i < chars.length; i++) {
      if (ADJACENCY[chars[i].toLowerCase()]) eligible.push(i);
    }
    if (eligible.length === 0) return null;
    const idx = eligible[randInt(0, eligible.length - 1)];
    const c = chars[idx];
    const lower = c.toLowerCase();
    const isUpper = c !== lower;
    const neighbors = ADJACENCY[lower];
    let repl = neighbors[randInt(0, neighbors.length - 1)];
    if (isUpper) repl = repl.toUpperCase();
    chars[idx] = repl;
    return { word: chars.join(''), index: idx };
  }

  // React/Vue-controlled inputs override the native value setter, so we set
  // through the native prototype setter to make sure the framework notices.
  function setNativeValue(element, value) {
    const proto = Object.getPrototypeOf(element);
    const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
    const nativeSetter = descriptor && descriptor.set;
    if (nativeSetter) {
      nativeSetter.call(element, value);
    } else {
      element.value = value;
    }
  }

  function isTextInputElement(el) {
    if (!el) return false;
    const tag = el.tagName;
    if (tag === 'TEXTAREA') return true;
    if (tag === 'INPUT') {
      const type = (el.type || 'text').toLowerCase();
      return ['text', 'search', 'email', 'url', 'tel', 'password', ''].includes(type);
    }
    return false;
  }

  function isContentEditable(el) {
    return !!el && el.isContentEditable;
  }

  function keyEventInit(char, extra) {
    let key = char;
    let code = '';
    if (char === '\n') { key = 'Enter'; code = 'Enter'; }
    else if (char === ' ') { key = ' '; code = 'Space'; }
    else if (/[a-zA-Z]/.test(char)) { code = 'Key' + char.toUpperCase(); }
    else if (/[0-9]/.test(char)) { code = 'Digit' + char; }
    return Object.assign({ key, code, bubbles: true, cancelable: true, composed: true }, extra);
  }

  // Deletes `charCount` characters immediately before the caret/end of the
  // field, dispatched as a single Ctrl+Backspace-style event (rather than
  // one Backspace per character) to mimic the "delete whole word" shortcut.
  async function deleteWordLikeCtrlBackspace(el, charCount) {
    const init = keyEventInit('Backspace', { key: 'Backspace', code: 'Backspace', ctrlKey: true });
    el.dispatchEvent(new KeyboardEvent('keydown', init));

    if (isTextInputElement(el)) {
      const newValue = el.value.slice(0, Math.max(0, el.value.length - charCount));
      setNativeValue(el, newValue);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    } else if (isContentEditable(el)) {
      for (let i = 0; i < charCount; i++) {
        document.execCommand('delete');
      }
    }

    el.dispatchEvent(new KeyboardEvent('keyup', init));
  }

  // Deletes exactly one character with a plain Backspace keystroke (used
  // repeatedly by backspace-only correction mode, one keystroke at a time,
  // with normal inter-keystroke delay between each).
  async function backspaceOneChar(el) {
    const init = keyEventInit('Backspace', { key: 'Backspace', code: 'Backspace' });
    el.dispatchEvent(new KeyboardEvent('keydown', init));

    if (isTextInputElement(el)) {
      setNativeValue(el, el.value.slice(0, -1));
      el.dispatchEvent(new Event('input', { bubbles: true }));
    } else if (isContentEditable(el)) {
      document.execCommand('delete');
    }

    el.dispatchEvent(new KeyboardEvent('keyup', init));
  }

  async function backspaceChars(el, count, charDelay) {
    for (let i = 0; i < count; i++) {
      if (stopRequested) return;
      await backspaceOneChar(el);
      await sleep(randInt(charDelay.min, charDelay.max));
    }
  }

  async function typeChar(el, char) {
    const init = keyEventInit(char);
    el.dispatchEvent(new KeyboardEvent('keydown', init));
    el.dispatchEvent(new KeyboardEvent('keypress', init));

    if (isTextInputElement(el)) {
      if (char === '\n') {
        // Most single-line inputs ignore newlines; textareas accept them.
        if (el.tagName === 'TEXTAREA') {
          setNativeValue(el, el.value + '\n');
        }
      } else {
        setNativeValue(el, el.value + char);
      }
      el.dispatchEvent(new Event('input', { bubbles: true }));
    } else if (isContentEditable(el)) {
      if (char === '\n') {
        document.execCommand('insertParagraph');
      } else {
        document.execCommand('insertText', false, char);
      }
    }

    el.dispatchEvent(new KeyboardEvent('keyup', init));
  }

  // Normal inter-keystroke delay, plus an extra 0.5–1.2s pause right after
  // a comma or period — mimicking the brief beat most people take at
  // punctuation while typing.
  async function postCharDelay(ch, charDelay) {
    await sleep(randInt(charDelay.min, charDelay.max));
    if (ch === ',' || ch === '.') {
      await sleep(randInt(500, 1200));
    }
  }

  // Types a string one character at a time using typeChar + postCharDelay.
  async function typeString(el, str, charDelay) {
    for (const ch of str) {
      if (stopRequested) return;
      await typeChar(el, ch);
      await postCharDelay(ch, charDelay);
    }
  }

  const MAX_ATTEMPTS_PER_WORD = 3; // safety cap so a run can't loop forever

  // Types a single word, checks it against the source word, and if it came
  // out wrong, corrects it using the configured deletion mode:
  //  - 'ctrlBackspace': wipe the whole typed word, retype from scratch
  //    (possibly mistyping again — loops until right, up to the cap).
  //  - 'backspace': backspace one key at a time, stopping exactly at the
  //    mistake, then type only the remaining correct tail — a single pass.
  //  - 'mixed': each time a correction is needed, randomly picks one of the
  //    two styles above (weighted by ctrlBackspaceChance).
  async function typeWordWithCorrection(el, word, mistakeProb, charDelay, deletionMode, ctrlBackspaceChance, stats) {
    let hadMistake = false;
    let attempt = 0;

    while (!stopRequested) {
      attempt++;
      const forceCorrect = attempt > MAX_ATTEMPTS_PER_WORD;
      const mistake = (!forceCorrect && Math.random() < mistakeProb) ? typoWord(word) : null;
      const attemptWord = mistake ? mistake.word : word;

      for (const ch of attemptWord) {
        if (stopRequested) return;
        await typeChar(el, ch);
        await postCharDelay(ch, charDelay);
      }

      if (!mistake) break; // typed correctly, done with this word

      hadMistake = true;
      stats.correctionAttempts++;
      await sleep(randInt(150, 320)); // brief pause, as if noticing the mistake

      const styleThisTime = deletionMode === 'mixed'
        ? (Math.random() * 100 < ctrlBackspaceChance ? 'ctrlBackspace' : 'backspace')
        : deletionMode;

      if (styleThisTime === 'backspace') {
        stats.backspaceOnlyCorrections++;
        const deleteCount = attemptWord.length - mistake.index;
        await backspaceChars(el, deleteCount, charDelay);
        const suffix = word.slice(mistake.index);
        await typeString(el, suffix, charDelay);
        break; // word is now exactly correct — single-pass fix, no retry loop
      } else {
        stats.ctrlBackspaceCorrections++;
        await deleteWordLikeCtrlBackspace(el, attemptWord.length);
        await sleep(randInt(80, 200));
        // loop continues: retype the whole word (may mistype again)
      }
    }

    stats.totalWords++;
    if (hadMistake) stats.wordsWithMistake++;
  }

  async function runTypingInner(rawText, options) {
    stopRequested = false;
    const el = document.activeElement;

    if (!el || (!isTextInputElement(el) && !isContentEditable(el))) {
      const result = {
        error: 'No text field is focused. Click into an input, textarea, or editable area on the page first, then click Start.',
        completedAt: Date.now(),
      };
      try { chrome.storage.local.set({ humanTyperLastResult: result }); } catch (e) { /* ignore */ }
      return result;
    }

    // Short pause before the first keystroke. Re-focus the field, since the
    // user just clicked in the side panel and the page may have lost focus.
    try { el.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
    await sleep(150);
    if (stopRequested) return { stopped: true };

    const {
      accuracy, tolerance,
      charDelayMin, charDelayMax,
      wordDelayMin, wordDelayMax,
      deletionMode,        // 'ctrlBackspace' | 'backspace' | 'mixed'
      ctrlBackspaceChance, // only used when deletionMode === 'mixed'
      keyboardMode,         // 'us' | 'es'
    } = options;

    const text = keyboardMode === 'us' ? transliterateForKeyboard(rawText) : rawText;

    // "Accuracy" controls how often a word is mistyped on its first attempt
    // (before self-correction) — not the accuracy of the final text, since
    // every word gets corrected until right, so the output always matches
    // your source text exactly.
    const chosenAccuracy = Math.min(
      100,
      Math.max(0, accuracy + (Math.random() * 2 - 1) * tolerance)
    );
    const mistakeProb = Math.max(0, 100 - chosenAccuracy) / 100;

    const charDelay = { min: charDelayMin, max: charDelayMax };
    const wordDelay = { min: wordDelayMin, max: wordDelayMax };

    // Split into alternating word / whitespace tokens so original spacing,
    // tabs, and newlines are preserved exactly.
    const tokens = text.split(/(\s+)/).filter((t) => t.length > 0);
    const stats = {
      totalWords: 0, wordsWithMistake: 0, correctionAttempts: 0,
      ctrlBackspaceCorrections: 0, backspaceOnlyCorrections: 0,
    };

    let wordsSinceRest = 0;
    let nextRestAt = randInt(5, 7);

    for (const token of tokens) {
      if (stopRequested) break;
      if (/^\s+$/.test(token)) {
        // Whitespace between words gets the (longer) word-boundary delay.
        for (const ch of token) {
          if (stopRequested) break;
          await typeChar(el, ch);
          await sleep(randInt(wordDelay.min, wordDelay.max));
        }
      } else {
        await typeWordWithCorrection(el, token, mistakeProb, charDelay, deletionMode, ctrlBackspaceChance, stats);
        wordsSinceRest++;
        if (wordsSinceRest >= nextRestAt && !stopRequested) {
          await sleep(randInt(500, 1200)); // periodic pause, as if pausing to think
          wordsSinceRest = 0;
          nextRestAt = randInt(5, 7);
        }
      }
    }

    const firstAttemptAccuracy = stats.totalWords
      ? (((stats.totalWords - stats.wordsWithMistake) / stats.totalWords) * 100).toFixed(2)
      : '100.00';

    const result = {
      started: true,
      totalWords: stats.totalWords,
      wordsWithMistake: stats.wordsWithMistake,
      correctionAttempts: stats.correctionAttempts,
      ctrlBackspaceCorrections: stats.ctrlBackspaceCorrections,
      backspaceOnlyCorrections: stats.backspaceOnlyCorrections,
      firstAttemptAccuracy,
      stopped: stopRequested,
      completedAt: Date.now(),
    };
    try { chrome.storage.local.set({ humanTyperLastResult: result }); } catch (e) { /* ignore */ }
    return result;
  }


  // ===================================================================
  // On-page "Type" button — floats next to a focused single-line input or
  // textarea and starts typing using the text + settings saved in the
  // side panel. Click again while typing to Stop.
  // ===================================================================
  let isTyping = false;
  let btnHost = null;
  let btnEl = null;
  let currentField = null;

  async function runTyping(rawText, options) {
    isTyping = true;
    updateButtonLabel();
    try {
      return await runTypingInner(rawText, options);
    } finally {
      isTyping = false;
      updateButtonLabel();
      if (currentField && document.activeElement !== currentField) hideButton();
    }
  }

  function isLineOrTextarea(el) {
    if (!el || !el.tagName || el.disabled || el.readOnly) return false;
    if (el.tagName === 'TEXTAREA') return true;
    if (el.tagName === 'INPUT') {
      const type = (el.type || 'text').toLowerCase();
      return ['text', 'search', 'email', 'url', 'tel'].includes(type);
    }
    return false;
  }

  function readSavedState(cb) {
    try {
      chrome.storage.local.get(['humanTyperState'], (r) => cb((r && r.humanTyperState) || {}));
    } catch (e) {
      cb({}); // extension was reloaded; refresh the page
    }
  }

  function buildOptions(st) {
    const num = (v, d) => { const n = parseFloat(v); return Number.isFinite(n) ? n : d; };
    const charDelayMin = num(st.charDelayMin, 120);
    const wordDelayMin = num(st.wordDelayMin, 150);
    return {
      accuracy: num(st.accuracy, 95),
      tolerance: num(st.tolerance, 1),
      charDelayMin,
      charDelayMax: Math.max(charDelayMin, num(st.charDelayMax, 180)),
      wordDelayMin,
      wordDelayMax: Math.max(wordDelayMin, num(st.wordDelayMax, 240)),
      deletionMode: st.deletionMode || 'mixed',
      ctrlBackspaceChance: num(st.ctrlBackspaceChance, 50),
      keyboardMode: st.keyboardMode || 'us',
    };
  }

  function ensureButton() {
    if (btnHost) return;
    btnHost = document.createElement('div');
    btnHost.style.cssText = 'all:initial;position:fixed;z-index:2147483647;display:none;';
    const root = btnHost.attachShadow({ mode: 'open' });
    root.innerHTML =
      '<style>' +
      'button{font:600 12px -apple-system,"Segoe UI",Roboto,sans-serif;background:#3c5adc;color:#fff;' +
      'border:none;border-radius:999px;padding:4px 10px;cursor:pointer;white-space:nowrap;' +
      'box-shadow:0 2px 6px rgba(0,0,0,.3);}' +
      'button:hover{background:#2f49b8}' +
      'button.stop{background:#d93025}' +
      '</style><button type="button">\u2328 Type</button>';
    btnEl = root.querySelector('button');
    // Keep focus in the field when the button is pressed.
    btnEl.addEventListener('mousedown', (e) => e.preventDefault());
    btnEl.addEventListener('click', onButtonClick);
    document.documentElement.appendChild(btnHost);
  }

  function updateButtonLabel() {
    if (!btnEl) return;
    btnEl.textContent = isTyping ? '\u25A0 Stop' : '\u2328 Type';
    btnEl.classList.toggle('stop', isTyping);
    positionButton();
  }

  function positionButton() {
    if (!btnHost || !currentField) return;
    const r = currentField.getBoundingClientRect();
    const bw = btnHost.offsetWidth || 64;
    const bh = btnHost.offsetHeight || 24;
    let top = r.top - bh - 2;
    if (top < 2) top = Math.min(r.bottom + 2, window.innerHeight - bh - 2);
    const left = Math.min(Math.max(2, r.right - bw), window.innerWidth - bw - 2);
    btnHost.style.top = top + 'px';
    btnHost.style.left = left + 'px';
  }

  function showButton(field) {
    ensureButton();
    currentField = field;
    btnHost.style.display = 'block';
    updateButtonLabel();
  }

  function hideButton() {
    if (btnHost) btnHost.style.display = 'none';
    currentField = null;
  }

  function flashButton(msg) {
    if (!btnEl) return;
    btnEl.textContent = msg;
    positionButton();
    setTimeout(updateButtonLabel, 2500);
  }

  function onButtonClick() {
    if (isTyping) {
      stopRequested = true;
      return;
    }
    readSavedState((st) => {
      if (!st.text) {
        flashButton('Paste text in the side panel first');
        return;
      }
      runTyping(st.text, buildOptions(st));
    });
  }

  document.addEventListener('focusin', (e) => {
    const target = e.composedPath ? e.composedPath()[0] : e.target;
    if (!isLineOrTextarea(target)) {
      if (!isTyping) hideButton();
      return;
    }
    readSavedState((st) => {
      if (st.showButton === false) { hideButton(); return; }
      showButton(target);
    });
  }, true);

  document.addEventListener('focusout', () => {
    setTimeout(() => {
      if (!isTyping && currentField && document.activeElement !== currentField) hideButton();
    }, 150);
  }, true);

  window.addEventListener('scroll', positionButton, true);
  window.addEventListener('resize', positionButton);

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.action === 'startTyping') {
      runTyping(msg.text, msg.options).then(sendResponse);
      return true; // async response
    }
    if (msg.action === 'stopTyping') {
      stopRequested = true;
      sendResponse({ stopped: true });
      return true;
    }
  });
})();