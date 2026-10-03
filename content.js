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
  let paused = false;        // true while the run is paused (Pause button)
  let liveApply = null;      // set during a run; applies fresh settings on Resume

  const rawSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  // Pause-aware sleep: the countdown only advances while not paused, and
  // Cancel ends it early. (Wall-clock based so background-tab timer
  // throttling can't stretch it.)
  async function sleep(ms) {
    let remaining = ms;
    let last = Date.now();
    while (remaining > 0 && !stopRequested) {
      await rawSleep(Math.min(100, remaining));
      const now = Date.now();
      if (!paused) remaining -= now - last;
      last = now;
    }
  }

  async function waitIfPaused() {
    while (paused && !stopRequested) await rawSleep(100);
  }

  // ---- Live status (read by the side panel to drive the blinking lamp) ----
  let statusState = { running: false, phase: 'idle', until: 0 };
  let heartbeat = null;

  function publishStatus() {
    try {
      chrome.storage.local.set({
        humanTyperStatus: Object.assign({}, statusState, { updatedAt: Date.now() }),
      });
    } catch (e) { /* extension reloaded; ignore */ }
  }
  function setPhase(phase, durationMs) {
    statusState.phase = phase;                       // 'typing' | 'word' | 'line' | 'idle'
    statusState.until = durationMs ? Date.now() + durationMs : 0;
    statusState.total = durationMs || 0;
    publishStatus();
  }
  function startStatus() {
    statusState.running = true;
    statusState.lastLine = null;   // {words, ms} of the most recent line-break pause
    statusState.lastLong = null;   // {words, ms} of the most recent long pause
    statusState.progress = null;   // {done, target} words toward the next long pause
    setPhase('typing');
    clearInterval(heartbeat);
    heartbeat = setInterval(publishStatus, 1000);    // keeps the panel's lamp "fresh"
  }
  function endStatus() {
    clearInterval(heartbeat);
    heartbeat = null;
    statusState.running = false;
    setPhase('idle');
  }
  // Break that Cancel can interrupt immediately and that freezes while paused.
  async function pauseFor(phase, ms) {
    setPhase(phase, ms);
    let remaining = ms;
    let last = Date.now();
    while (!stopRequested && remaining > 0) {
      await rawSleep(Math.min(200, remaining));
      const now = Date.now();
      if (!paused) remaining -= now - last;
      last = now;
      statusState.until = now + Math.max(0, remaining);
    }
    if (!stopRequested) setPhase('typing');
  }

  // ---- Configurable breaks (seconds / words; set from the side panel) ----
  const BREAK_DEFAULTS = {
    lineMinS: 0.5, lineMaxS: 3, lineFullWords: 25,
    everyMin: 25, everyMax: 40,
    longMinS: 5, longMaxS: 30,
    punctMinS: 0.5, punctMaxS: 1.2,
  };
  let brk = Object.assign({}, BREAK_DEFAULTS);

  function readBreakOptions(o) {
    o = o || {};
    const n = (v, d) => { const x = parseFloat(v); return Number.isFinite(x) && x >= 0 ? x : d; };
    const d = BREAK_DEFAULTS;
    const lineMinS = n(o.lineBreakMin, d.lineMinS);
    const everyMin = Math.max(1, Math.round(n(o.longEveryMin, d.everyMin)));
    const longMinS = n(o.longPauseMin, d.longMinS);
    const punctMinS = n(o.punctPauseMin, d.punctMinS);
    return {
      lineMinS,
      lineMaxS: Math.max(lineMinS, n(o.lineBreakMax, d.lineMaxS)),
      lineFullWords: Math.max(1, Math.round(n(o.lineBreakFullWords, d.lineFullWords))),
      everyMin,
      everyMax: Math.max(everyMin, Math.round(n(o.longEveryMax, d.everyMax))),
      longMinS,
      longMaxS: Math.max(longMinS, n(o.longPauseMax, d.longMaxS)),
      punctMinS,
      punctMaxS: Math.max(punctMinS, n(o.punctPauseMax, d.punctMaxS)),
    };
  }

  // Line-break wait scales with the length of the last sentence typed before
  // the break: short sentence -> min, sentence of `lineFullWords`+ words -> max,
  // with a little jitter, always kept inside [min, max].
  function lineBreakPauseMs(textSinceLastBreak) {
    const sentences = textSinceLastBreak.trim().split(/(?<=[.!?\u2026])\s+/).filter(Boolean);
    const last = sentences.length ? sentences[sentences.length - 1] : '';
    const words = last.split(/\s+/).filter(Boolean).length;
    const minMs = brk.lineMinS * 1000;
    const maxMs = brk.lineMaxS * 1000;
    const ratio = Math.min(words, brk.lineFullWords) / brk.lineFullWords;
    const base = minMs + (maxMs - minMs) * ratio;
    const jitter = (Math.random() * 2 - 1) * Math.min(300, (maxMs - minMs) * 0.15);
    const ms = Math.round(Math.min(maxMs, Math.max(minMs, base + jitter)));
    return { ms, words };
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
    await waitIfPaused();
    if (stopRequested) return;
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
    await waitIfPaused();
    if (stopRequested) return;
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
    await waitIfPaused();
    if (stopRequested) return;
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
      await sleep(randInt(Math.round(brk.punctMinS * 1000), Math.round(brk.punctMaxS * 1000)));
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

    let {
      accuracy, tolerance,
      charDelayMin, charDelayMax,
      wordDelayMin, wordDelayMax,
      deletionMode,        // 'ctrlBackspace' | 'backspace' | 'mixed'
      ctrlBackspaceChance, // only used when deletionMode === 'mixed'
      keyboardMode,         // 'us' | 'es'
    } = options;
    brk = readBreakOptions(options);

    const text = keyboardMode === 'us' ? transliterateForKeyboard(rawText) : rawText;

    // "Accuracy" controls how often a word is mistyped on its first attempt
    // (before self-correction) — not the accuracy of the final text, since
    // every word gets corrected until right, so the output always matches
    // your source text exactly.
    const computeMistakeProb = (acc, tol) => {
      const chosen = Math.min(100, Math.max(0, acc + (Math.random() * 2 - 1) * tol));
      return Math.max(0, 100 - chosen) / 100;
    };
    let mistakeProb = computeMistakeProb(accuracy, tolerance);

    const charDelay = { min: charDelayMin, max: charDelayMax };
    const wordDelay = { min: wordDelayMin, max: wordDelayMax };

    // Split into alternating word / whitespace tokens so original spacing,
    // tabs, and newlines are preserved exactly.
    const tokens = text.split(/(\s+)/).filter((t) => t.length > 0);
    const stats = {
      totalWords: 0, wordsWithMistake: 0, correctionAttempts: 0,
      ctrlBackspaceCorrections: 0, backspaceOnlyCorrections: 0,
    };

    let sinceBreak = ''; // text typed since the last line break
    let wordsSinceRest = 0;
    let nextRestAt = randInt(brk.everyMin, brk.everyMax);
    statusState.progress = { done: 0, target: nextRestAt };

    // The long pause is only taken at a natural boundary: once the word count
    // has reached the target, it waits for the next line break or punctuation
    // symbol (see `endsWithSymbol` / the newline branch below).
    const endsWithSymbol = (tok) => /[,.;:!?\u2026]["')\]\u201d\u2019]*$/.test(tok);
    async function takeLongPause() {
      const longMs = randInt(Math.round(brk.longMinS * 1000), Math.round(brk.longMaxS * 1000));
      statusState.lastLong = { words: wordsSinceRest, ms: longMs };
      await pauseFor('word', longMs);
      wordsSinceRest = 0;
      nextRestAt = randInt(brk.everyMin, brk.everyMax);
      statusState.progress = { done: 0, target: nextRestAt };
      publishStatus();
    }

    // Called on Resume: picks up whatever settings are in the panel now.
    // (Text and keyboard layout are fixed for the run; everything else applies.)
    liveApply = (o) => {
      const oldEvery = [brk.everyMin, brk.everyMax];
      mistakeProb = computeMistakeProb(o.accuracy, o.tolerance);
      charDelay.min = o.charDelayMin; charDelay.max = o.charDelayMax;
      wordDelay.min = o.wordDelayMin; wordDelay.max = o.wordDelayMax;
      deletionMode = o.deletionMode;
      ctrlBackspaceChance = o.ctrlBackspaceChance;
      brk = readBreakOptions(o);
      if (brk.everyMin !== oldEvery[0] || brk.everyMax !== oldEvery[1]) {
        nextRestAt = randInt(brk.everyMin, brk.everyMax);
        statusState.progress = { done: wordsSinceRest, target: nextRestAt };
      }
      try { el.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
    };

    for (let ti = 0; ti < tokens.length; ti++) {
      const token = tokens[ti];
      const nextToken = tokens[ti + 1];
      if (stopRequested) break;
      if (/^\s+$/.test(token)) {
        // Whitespace between words gets the (longer) word-boundary delay.
        for (const ch of token) {
          if (stopRequested) break;
          await typeChar(el, ch);
          await sleep(randInt(wordDelay.min, wordDelay.max));
          if (ch === '\n') {
            const lp = lineBreakPauseMs(sinceBreak); // based on the last sentence's length
            sinceBreak = '';
            if (wordsSinceRest >= nextRestAt && !stopRequested) {
              await takeLongPause(); // target reached -> long pause at this line break
            } else if (!stopRequested) {
              statusState.lastLine = { words: lp.words, ms: lp.ms };
              await pauseFor('line', lp.ms);
            }
          } else {
            sinceBreak += ch;
          }
        }
      } else {
        await typeWordWithCorrection(el, token, mistakeProb, charDelay, deletionMode, ctrlBackspaceChance, stats);
        sinceBreak += token;
        wordsSinceRest++;
        statusState.progress = { done: wordsSinceRest, target: nextRestAt };
        publishStatus();
        // If a line break comes right after this word, don't pause yet: the break is
        // inserted first and the long pause is taken after it (newline branch below).
        const breakFollows = !!nextToken && nextToken.includes('\n');
        if (wordsSinceRest >= nextRestAt && !stopRequested && endsWithSymbol(token) && !breakFollows) {
          await takeLongPause(); // target reached -> pause at this punctuation symbol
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
    paused = false;
    statusState.paused = false;
    updateButtonLabel();
    startStatus();
    try {
      return await runTypingInner(rawText, options);
    } finally {
      isTyping = false;
      paused = false;
      statusState.paused = false;
      liveApply = null;
      endStatus();
      updateButtonLabel();
      if (currentField && document.activeElement !== currentField) hideButton();
    }
  }

  // ---- Pause / Resume / Cancel ----
  function pauseTyping() {
    if (!statusState.running || paused) return false;
    paused = true;
    statusState.paused = true;
    publishStatus();
    updateButtonLabel();
    return true;
  }
  function resumeTyping(options) {
    if (!paused) return false;
    if (options && liveApply) liveApply(options);
    paused = false;
    statusState.paused = false;
    publishStatus();
    updateButtonLabel();
    return true;
  }
  function cancelTyping() {
    const wasRunning = !!statusState.running;
    stopRequested = true;
    paused = false;
    statusState.paused = false;
    publishStatus();
    return wasRunning;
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
    const charDelayMin = num(st.charDelayMin, 70);
    const wordDelayMin = num(st.wordDelayMin, 120);
    return {
      accuracy: num(st.accuracy, 95),
      tolerance: num(st.tolerance, 1),
      charDelayMin,
      charDelayMax: Math.max(charDelayMin, num(st.charDelayMax, 120)),
      wordDelayMin,
      wordDelayMax: Math.max(wordDelayMin, num(st.wordDelayMax, 200)),
      deletionMode: st.deletionMode || 'mixed',
      ctrlBackspaceChance: num(st.ctrlBackspaceChance, 50),
      keyboardMode: st.keyboardMode || 'us',
      lineBreakMin: st.lineBreakMin,
      lineBreakMax: st.lineBreakMax,
      lineBreakFullWords: st.lineBreakFullWords,
      longEveryMin: st.longEveryMin,
      longEveryMax: st.longEveryMax,
      longPauseMin: st.longPauseMin,
      longPauseMax: st.longPauseMax,
      punctPauseMin: st.punctPauseMin,
      punctPauseMax: st.punctPauseMax,
    };
  }

  let cancelEl = null;

  function ensureButton() {
    if (btnHost) return;
    btnHost = document.createElement('div');
    btnHost.style.cssText = 'all:initial;position:fixed;z-index:2147483647;display:none;';
    const root = btnHost.attachShadow({ mode: 'open' });
    root.innerHTML =
      '<style>' +
      '.wrap{display:flex;gap:4px;align-items:center}' +
      'button{font:600 12px -apple-system,"Segoe UI",Roboto,sans-serif;color:#fff;border:none;' +
      'border-radius:999px;padding:4px 10px;cursor:pointer;white-space:nowrap;' +
      'box-shadow:0 2px 6px rgba(0,0,0,.3);}' +
      '#main{background:#3c5adc}#main:hover{background:#2f49b8}' +
      '#main.pause{background:#d98c00}#main.resume{background:#1e8e3e}' +
      '#cancel{background:#d93025;padding:4px 8px}' +
      '.lamp{display:inline-block;width:8px;height:8px;border-radius:50%;background:#fff;margin-right:6px;animation:blink 1s step-end infinite}' +
      '@keyframes blink{50%{opacity:.15}}' +
      '</style><div class="wrap"><button id="main" type="button">\u2328 Type</button>' +
      '<button id="cancel" type="button" title="Cancel this run" hidden>\u2715</button></div>';
    btnEl = root.querySelector('#main');
    cancelEl = root.querySelector('#cancel');
    // Keep focus in the field when a button is pressed.
    btnEl.addEventListener('mousedown', (e) => e.preventDefault());
    cancelEl.addEventListener('mousedown', (e) => e.preventDefault());
    btnEl.addEventListener('click', onButtonClick);
    cancelEl.addEventListener('click', () => cancelTyping());
    document.documentElement.appendChild(btnHost);
  }

  function updateButtonLabel() {
    if (!btnEl) return;
    if (!isTyping) {
      btnEl.innerHTML = '\u2328 Type';
      btnEl.className = '';
      cancelEl.hidden = true;
    } else if (paused) {
      btnEl.innerHTML = '\u25B6 Resume';
      btnEl.className = 'resume';
      cancelEl.hidden = false;
    } else {
      btnEl.innerHTML = '<span class="lamp"></span>Pause';
      btnEl.className = 'pause';
      cancelEl.hidden = true;
    }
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
      if (paused) {
        // Resume using whatever settings are currently saved in the side panel.
        readSavedState((st) => resumeTyping(buildOptions(st)));
      } else {
        pauseTyping();
      }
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
    if (msg.action === 'pauseTyping') {
      sendResponse({ ok: pauseTyping() });
      return true;
    }
    if (msg.action === 'resumeTyping') {
      sendResponse({ ok: resumeTyping(msg.options) });
      return true;
    }
    if (msg.action === 'stopTyping') {
      sendResponse({ ok: cancelTyping(), stopped: true });
      return true;
    }
  });
})();