(() => {
  "use strict";

  const HOVER_DELAY_MS = 200;
  const HIDE_DELAY_MS = 200;
  const MAX_CACHED_BUCKETS = 12;
  const EXCLUDED_TEXT_SELECTOR = [
    "input",
    "textarea",
    "select",
    "option",
    "button",
    "label",
    "summary",
    "code",
    "pre",
    "nav",
    "menu",
    "script",
    "style",
    "noscript",
    "template",
    "svg",
    "[contenteditable]:not([contenteditable='false'])",
    "[inert]",
    "[aria-hidden='true']",
    "[role='button']",
    "[role='textbox']",
    "[role='searchbox']",
    "[role='combobox']",
    "[role='listbox']",
    "[role='option']",
    "[role='menu']",
    "[role='menubar']",
    "[role='menuitem']",
    "[role='menuitemcheckbox']",
    "[role='menuitemradio']",
    "[role='navigation']",
    "[role='toolbar']",
    "[role='tab']",
    "[role='switch']",
    "[role='slider']",
    "[role='spinbutton']",
  ].join(",");
  const WORD_CHARACTER = /[A-Za-zÀ-ÖØ-öø-ÿ'’‘-]/;
  const HAS_LATIN_LETTER = /[A-Za-zÀ-ÖØ-öø-ÿ]/;
  const MORPHOLOGY_LABELS = {
    p: "过去式",
    d: "过去分词",
    i: "现在分词",
    3: "第三人称",
    r: "比较级",
    t: "最高级",
    s: "复数",
    0: "原形",
  };

  const bucketCache = new Map();
  const bucketPromises = new Map();
  const encoder = new TextEncoder();

  let candidate = null;
  let hoverTimer = null;
  let hideTimer = null;
  let lookupGeneration = 0;
  let tooltipHost = null;
  let tooltip = null;
  let tooltipElements = null;
  let tooltipStylesPromise = null;
  let activeUtterance = null;
  let pointerInsideTooltip = false;

  function normalizeWord(word) {
    return word
      .normalize("NFKC")
      .toLowerCase()
      .replace(/[’‘]/g, "'")
      .trim();
  }

  function fnv1aUtf8(value) {
    let hash = 0x811c9dc5;
    for (const byte of encoder.encode(value)) {
      hash ^= byte;
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash >>> 0;
  }

  function bucketName(key) {
    return (fnv1aUtf8(key) & 0xff).toString(16).padStart(2, "0");
  }

  function touchCachedBucket(name, data) {
    bucketCache.delete(name);
    bucketCache.set(name, data);
    while (bucketCache.size > MAX_CACHED_BUCKETS) {
      bucketCache.delete(bucketCache.keys().next().value);
    }
  }

  async function loadBucket(name) {
    if (bucketCache.has(name)) {
      const data = bucketCache.get(name);
      touchCachedBucket(name, data);
      return data;
    }
    if (bucketPromises.has(name)) {
      return bucketPromises.get(name);
    }

    const promise = fetch(chrome.runtime.getURL(`dictionary/${name}.json`))
      .then((response) => {
        if (!response.ok) {
          throw new Error(`Dictionary shard ${name} returned ${response.status}`);
        }
        return response.json();
      })
      .then((data) => {
        touchCachedBucket(name, data);
        return data;
      })
      .finally(() => bucketPromises.delete(name));

    bucketPromises.set(name, promise);
    return promise;
  }

  async function rawLookup(key) {
    const bucket = await loadBucket(bucketName(key));
    return bucket[key] || null;
  }

  function lemmaFromExchange(exchange) {
    const item = exchange
      .split("/")
      .find((part) => part.startsWith("0:"));
    return item ? normalizeWord(item.slice(2)) : "";
  }

  async function lookup(word) {
    const key = normalizeWord(word);
    const candidates = [key];
    if (key.endsWith("'s")) candidates.push(key.slice(0, -2));
    if (key.endsWith("s'")) candidates.push(key.slice(0, -1));

    for (const candidateKey of candidates) {
      const entry = await rawLookup(candidateKey);
      if (!entry) continue;

      if (!entry[2] && entry[4]) {
        const lemma = lemmaFromExchange(entry[4]);
        if (lemma && lemma !== candidateKey) {
          const lemmaEntry = await rawLookup(lemma);
          if (lemmaEntry?.[2]) return lemmaEntry;
        }
      }
      return entry;
    }
    return null;
  }

  function caretAtPoint(x, y) {
    if (document.caretPositionFromPoint) {
      const position = document.caretPositionFromPoint(x, y);
      return position
        ? { node: position.offsetNode, offset: position.offset }
        : null;
    }
    if (document.caretRangeFromPoint) {
      const range = document.caretRangeFromPoint(x, y);
      return range
        ? { node: range.startContainer, offset: range.startOffset }
        : null;
    }
    return null;
  }

  function isExcludedTextContainer(element) {
    if (!(element instanceof Element)) return true;
    if (document.designMode === "on" || element.isContentEditable) return true;
    return Boolean(element.closest(EXCLUDED_TEXT_SELECTOR));
  }

  function isVisibleTextContainer(element) {
    if (typeof element.checkVisibility === "function") {
      return element.checkVisibility({
        checkOpacity: true,
        checkVisibilityCSS: true,
      });
    }

    const style = getComputedStyle(element);
    return (
      style.display !== "none" &&
      style.visibility !== "hidden" &&
      style.visibility !== "collapse" &&
      Number.parseFloat(style.opacity) !== 0
    );
  }

  function wordAtPoint(x, y, eventTarget) {
    const target = eventTarget instanceof Element ? eventTarget : null;
    if (!target || isExcludedTextContainer(target)) return null;

    const caret = caretAtPoint(x, y);
    if (!caret || caret.node.nodeType !== Node.TEXT_NODE) return null;
    const parent = caret.node.parentElement;
    if (!parent || isExcludedTextContainer(parent)) return null;

    const text = caret.node.textContent || "";
    let offset = Math.min(caret.offset, text.length - 1);
    if (offset < 0) return null;
    if (!WORD_CHARACTER.test(text[offset]) && offset > 0 && WORD_CHARACTER.test(text[offset - 1])) {
      offset -= 1;
    }
    if (!WORD_CHARACTER.test(text[offset])) return null;

    let start = offset;
    let end = offset + 1;
    while (start > 0 && WORD_CHARACTER.test(text[start - 1])) start -= 1;
    while (end < text.length && WORD_CHARACTER.test(text[end])) end += 1;

    while (start < end && /['’‘-]/.test(text[start])) start += 1;
    while (end > start && /['’‘-]/.test(text[end - 1])) end -= 1;
    const word = text.slice(start, end);
    if (!word || !HAS_LATIN_LETTER.test(word)) return null;

    const range = document.createRange();
    range.setStart(caret.node, start);
    range.setEnd(caret.node, end);
    const rect = range.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    if (!isVisibleTextContainer(parent)) return null;
    if (x < rect.left - 2 || x > rect.right + 2 || y < rect.top - 2 || y > rect.bottom + 2) {
      return null;
    }
    return { node: caret.node, start, end, word, rect };
  }

  function sameCandidate(left, right) {
    return Boolean(
      left &&
        right &&
        left.node === right.node &&
        left.start === right.start &&
        left.end === right.end
    );
  }

  async function ensureTooltip() {
    if (tooltip) return;

    tooltipHost = document.createElement("div");
    tooltipHost.id = "ecdict-tooltip-host";
    Object.assign(tooltipHost.style, {
      position: "fixed",
      inset: "0",
      zIndex: "2147483647",
      pointerEvents: "none",
    });

    const shadow = tooltipHost.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    tooltip = document.createElement("section");
    tooltip.className = "ecdict-tooltip";
    tooltip.setAttribute("role", "tooltip");
    tooltip.innerHTML = `
      <div class="ecdict-heading">
        <span class="ecdict-word"></span>
        <span class="ecdict-phonetic"></span>
        <button class="ecdict-speak-button" type="button" title="朗读单词" aria-label="朗读单词">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M4 9v6h4l5 4V5L8 9H4Zm12.5 3a4.5 4.5 0 0 0-2.1-3.8v7.6a4.5 4.5 0 0 0 2.1-3.8Zm-2.1-8.2v2.1a7 7 0 0 1 0 12.2v2.1a9 9 0 0 0 0-16.4Z"></path>
          </svg>
        </button>
      </div>
      <div class="ecdict-pos-list"></div>
      <div class="ecdict-meanings"></div>
      <div class="ecdict-morphology"></div>
    `;
    shadow.append(style, tooltip);
    document.documentElement.appendChild(tooltipHost);

    tooltipElements = {
      word: tooltip.querySelector(".ecdict-word"),
      phonetic: tooltip.querySelector(".ecdict-phonetic"),
      speakButton: tooltip.querySelector(".ecdict-speak-button"),
      posList: tooltip.querySelector(".ecdict-pos-list"),
      meanings: tooltip.querySelector(".ecdict-meanings"),
      morphology: tooltip.querySelector(".ecdict-morphology"),
    };

    tooltip.addEventListener("mouseenter", enterTooltip);
    tooltip.addEventListener("mouseleave", leaveTooltip);
    tooltipElements.speakButton.hidden = !supportsSpeechSynthesis();
    tooltipElements.speakButton.addEventListener("pointerdown", keepTooltipInteractionLocal);
    tooltipElements.speakButton.addEventListener("mousedown", keepTooltipInteractionLocal);
    tooltipElements.speakButton.addEventListener("click", speakCurrentWord);

    tooltipStylesPromise ||= fetch(chrome.runtime.getURL("src/tooltip.css"))
      .then((response) => response.text())
      .then((css) => {
        style.textContent = css;
      })
      .catch((error) => console.warn("[ECDICT] Tooltip styles failed to load", error));
    await tooltipStylesPromise;
  }

  function formatPhonetic(value) {
    if (!value) return "";
    if (/^[\[/].*[\]/]$/.test(value)) return value;
    return `/${value}/`;
  }

  function supportsSpeechSynthesis() {
    return (
      "speechSynthesis" in window &&
      typeof window.SpeechSynthesisUtterance === "function"
    );
  }

  function keepTooltipInteractionLocal(event) {
    event.stopPropagation();
    cancelHide();
  }

  function speakCurrentWord(event) {
    event.preventDefault();
    keepTooltipInteractionLocal(event);

    const word = tooltipElements.word.textContent.trim();
    if (!word || !supportsSpeechSynthesis()) return;

    if (activeUtterance) {
      window.speechSynthesis.cancel();
    }

    const utterance = new window.SpeechSynthesisUtterance(word);
    utterance.lang = "en-US";
    activeUtterance = utterance;

    const clearActiveUtterance = () => {
      if (activeUtterance === utterance) activeUtterance = null;
    };
    utterance.addEventListener("end", clearActiveUtterance, { once: true });
    utterance.addEventListener("error", clearActiveUtterance, { once: true });
    window.speechSynthesis.speak(utterance);
  }

  function renderMorphology(exchange) {
    if (!exchange) return "";
    return exchange
      .split("/")
      .map((part) => {
        const separator = part.indexOf(":");
        if (separator < 1) return "";
        const type = part.slice(0, separator);
        const value = part.slice(separator + 1);
        const label = MORPHOLOGY_LABELS[type];
        return label && value ? `${label} ${value}` : "";
      })
      .filter(Boolean)
      .slice(0, 5)
      .join(" · ");
  }

  function positionTooltip(anchorRect) {
    const gap = 8;
    const margin = 12;
    const tooltipRect = tooltip.getBoundingClientRect();
    let left = anchorRect.left;
    left = Math.max(margin, Math.min(left, window.innerWidth - tooltipRect.width - margin));

    let top = anchorRect.bottom + gap;
    if (top + tooltipRect.height > window.innerHeight - margin) {
      top = anchorRect.top - tooltipRect.height - gap;
    }
    top = Math.max(margin, Math.min(top, window.innerHeight - tooltipRect.height - margin));
    tooltip.style.left = `${Math.round(left)}px`;
    tooltip.style.top = `${Math.round(top)}px`;
  }

  function showTooltip(entry, anchorRect) {
    const [word, phonetic, translation, pos, exchange] = entry;
    tooltipElements.word.textContent = word;
    tooltipElements.phonetic.textContent = formatPhonetic(phonetic);
    tooltipElements.phonetic.hidden = !phonetic;

    tooltipElements.posList.replaceChildren();
    const positions = pos.split("/").filter(Boolean);
    for (const value of positions) {
      const item = document.createElement("span");
      item.className = "ecdict-pos";
      item.textContent = value;
      tooltipElements.posList.appendChild(item);
    }
    tooltipElements.posList.hidden = positions.length === 0;

    tooltipElements.meanings.replaceChildren();
    const meanings = translation.split(/\r?\n/).filter(Boolean);
    for (const value of meanings.length ? meanings : ["暂无中文释义"]) {
      const item = document.createElement("div");
      item.className = "ecdict-meaning";
      item.textContent = value;
      tooltipElements.meanings.appendChild(item);
    }

    const morphology = renderMorphology(exchange);
    tooltipElements.morphology.textContent = morphology;
    tooltipElements.morphology.hidden = !morphology;
    tooltip.dataset.visible = "true";
    positionTooltip(anchorRect);
  }

  function hideTooltip() {
    if (tooltip) tooltip.dataset.visible = "false";
    pointerInsideTooltip = false;
  }

  function cancelHide() {
    if (hideTimer) clearTimeout(hideTimer);
    hideTimer = null;
  }

  function scheduleHide() {
    cancelHide();
    hideTimer = setTimeout(hideTooltip, HIDE_DELAY_MS);
  }

  function clearHoverTimer() {
    if (hoverTimer) clearTimeout(hoverTimer);
    hoverTimer = null;
  }

  function enterTooltip() {
    if (!pointerInsideTooltip) {
      pointerInsideTooltip = true;
      candidate = null;
      ++lookupGeneration;
      clearHoverTimer();
    }
    cancelHide();
  }

  function leaveTooltip() {
    pointerInsideTooltip = false;
    scheduleHide();
  }

  function beginLookup(nextCandidate) {
    clearHoverTimer();
    const generation = ++lookupGeneration;
    hoverTimer = setTimeout(async () => {
      try {
        const entry = await lookup(nextCandidate.word);
        if (generation !== lookupGeneration || !sameCandidate(candidate, nextCandidate)) return;
        if (entry) {
          await ensureTooltip();
          if (generation !== lookupGeneration || !sameCandidate(candidate, nextCandidate)) return;
          showTooltip(entry, nextCandidate.rect);
        } else {
          hideTooltip();
        }
      } catch (error) {
        console.warn("[ECDICT] Lookup failed", error);
        hideTooltip();
      }
    }, HOVER_DELAY_MS);
  }

  function onMouseMove(event) {
    if (tooltipHost && event.composedPath().includes(tooltipHost)) {
      enterTooltip();
      return;
    }

    pointerInsideTooltip = false;

    const nextCandidate = wordAtPoint(event.clientX, event.clientY, event.target);
    if (sameCandidate(candidate, nextCandidate)) {
      cancelHide();
      return;
    }

    candidate = nextCandidate;
    ++lookupGeneration;
    clearHoverTimer();
    scheduleHide();
    if (nextCandidate) beginLookup(nextCandidate);
  }

  document.addEventListener("mousemove", onMouseMove, { passive: true });
  document.addEventListener("mouseout", (event) => {
    if (!event.relatedTarget) {
      candidate = null;
      ++lookupGeneration;
      clearHoverTimer();
      scheduleHide();
    }
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") hideTooltip();
  });
  window.addEventListener(
    "scroll",
    () => {
      candidate = null;
      ++lookupGeneration;
      clearHoverTimer();
      hideTooltip();
    },
    { passive: true, capture: true }
  );
})();
