if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}

// Low-RAM guardrails for 1 GB RAM / ~2 GB free ROM Android 9
const DOM_WINDOW_SIZE = 35;
const MAX_HISTORY_TURNS = 6;
const MAX_SNIPPET_CHARS = 8000;

const MODES = {
  default: 'Give clear, accurate, well-structured answers.',
  tutor: 'Explain underlying physical or mathematical principles and intuition before formulas or final answers.',
  coder: 'Provide clean, memory-safe, production-grade code with edge-case checks and complexity trade-offs.',
  hw: 'Act as a Computer & Embedded Systems Engineer. Provide pinout tables, component BOM with resistor/capacitor values, power/voltage safety checks, and complete Arduino C++, MicroPython, or Verilog code.',
  science: 'Act as a Science & Engineering Lab Mentor. Show governing equations, SI units, assumptions, and step-by-step derivations.',
  critic: 'Challenge assumptions, spot hardware/software failure modes, and verify logic rigorously.',
  story: 'Write imaginative, vivid, tech-savvy answers while keeping facts clearly labeled.'
};

const BLUEPRINTS = [
  {
    name: 'Hardware Project Blueprint (ESP32 / Arduino)',
    text: 'Design a complete hardware + firmware build for this project:\n- Goal:\n- Microcontroller (e.g., ESP32 / Arduino Uno):\nInclude: 1) Pinout wiring table, 2) Component BOM with values, 3) Voltage/current safety checks, 4) Complete ready-to-flash code.\n'
  },
  {
    name: 'Digital Logic / Verilog Module + Testbench',
    text: 'Design a synthesizable Verilog module and testbench for this digital logic block, including state table and timing notes:\n'
  },
  {
    name: 'Full Software Tool (Single-File App)',
    text: 'Write clean, self-contained code (specify JavaScript, Python, or HTML+CSS+JS) that I can test directly in mustAi CodeRun:\n'
  },
  {
    name: 'Physics / Chemistry Lab Experiment Design',
    text: 'Design a safe, measurable lab experiment to test this hypothesis, including variables, equations, error sources, and expected data table:\n'
  },
  {
    name: 'First Principles Breakdown',
    text: 'Explain the core mechanism and underlying principles before any formula or summary:\n'
  }
];

const CODE_PRESETS = {
  js: `// Standalone JavaScript (runs offline in sandbox)
function ohmsLaw({ v, i, r }) {
  if (v == null) v = i * r;
  if (i == null) i = v / r;
  if (r == null) r = v / i;
  return { V: v, I_mA: +(i * 1000).toFixed(2), R: r, Power_mW: +(v * i * 1000).toFixed(2) };
}
console.log("LED 5V / 220 ohm:", ohmsLaw({ v: 5 - 2.0, r: 220 }));`,
  py: `# Python 3 (loads Pyodide WebAssembly on demand)
import math

def rc_cutoff(r_ohms, c_farads):
    tau = r_ohms * c_farads
    fc = 1 / (2 * math.pi * tau)
    return round(tau * 1000, 3), round(fc, 2)

tau_ms, fc_hz = rc_cutoff(10000, 100e-9)
print(f"RC Tau: {tau_ms} ms | Cutoff Freq: {fc_hz} Hz")`,
  webHtml: `<div class="card"><h3>Logic Gate Tester</h3><button id="toggle">Toggle Input A: <span id="a">0</span></button><p>NOT A = <strong id="out">1</strong></p></div>`,
  webCss: `body{font-family:sans-serif;background:#080d18;color:#f8fafc;padding:12px}.card{border:1px solid rgba(148,163,184,0.2);padding:12px;border-radius:14px;background:#131e34}button{padding:7px 12px;background:#0284c7;color:#fff;border:none;border-radius:8px;cursor:pointer}`,
  webJs: `let a=0;document.getElementById("toggle").onclick=()=>{a=a?0:1;document.getElementById("a").textContent=a;document.getElementById("out").textContent=a?0:1;console.log("Input A:",a,"NOT A:",a?0:1);};`
};

const ATOMIC_MASSES = {
  H: 1.008, He: 4.0026, Li: 6.94, Be: 9.0122, B: 10.81, C: 12.011, N: 14.007, O: 15.999,
  F: 18.998, Ne: 20.18, Na: 22.99, Mg: 24.305, Al: 26.982, Si: 28.085, P: 30.974, S: 32.06,
  Cl: 35.45, Ar: 39.948, K: 39.098, Ca: 40.078, Ti: 47.867, Cr: 51.996, Mn: 54.938, Fe: 55.845,
  Co: 58.933, Ni: 58.693, Cu: 63.546, Zn: 65.38, Br: 79.904, Ag: 107.87, I: 126.9, Ba: 137.33, Au: 196.97, Pb: 207.2
};

const GEMINI_MODELS = ['gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.5-flash-lite'];
const POMODORO_MODES = {
  focus: { label: 'Focus Session', seconds: 25 * 60 },
  short: { label: 'Short Break', seconds: 5 * 60 },
  long: { label: 'Long Break', seconds: 15 * 60 }
};

let db;
let chats = [];
let cards = [];
let currentChatId = null;
let showAllInChat = false;
let cardIndex = 0;
let showCardBack = false;
let pendingAttachment = null;
let isBusy = false;

let keys = JSON.parse(localStorage.getItem('mustai_keys') || '{}');
let customPersona = localStorage.getItem('mustai_custom_persona') || 'Be sharp, concise, practical, and technically accurate.';
let quickNote = localStorage.getItem('mustai_quick_note') || '';
let codeState = JSON.parse(localStorage.getItem('mustai_code_v6') || 'null') || {
  lang: 'js',
  js: CODE_PRESETS.js,
  py: CODE_PRESETS.py,
  webHtml: CODE_PRESETS.webHtml,
  webCss: CODE_PRESETS.webCss,
  webJs: CODE_PRESETS.webJs
};
let consoleLogs = [];
let pyodideInstance = null;
let pyodideLoading = false;

let pomoPhase = 'focus';
let pomoRemaining = POMODORO_MODES.focus.seconds;
let pomoRunning = false;
let pomoInterval = null;
let pomoCompleted = 0;

window.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || data.source !== 'mustai-sandbox') return;
  appendConsole(String(data.line));
});

function appendConsole(line) {
  consoleLogs.push(line);
  if (consoleLogs.length > 50) consoleLogs.shift();
  const out = document.getElementById('sandboxConsole');
  if (out) out.textContent = consoleLogs.join('\n');
}

const openReq = indexedDB.open('mustAiDB', 2);
openReq.onupgradeneeded = (e) => {
  const d = e.target.result;
  if (!d.objectStoreNames.contains('chats')) d.createObjectStore('chats', { keyPath: 'id' });
  if (!d.objectStoreNames.contains('queue')) d.createObjectStore('queue', { keyPath: 'id', autoIncrement: true });
  if (!d.objectStoreNames.contains('cards')) d.createObjectStore('cards', { keyPath: 'id' });
};
openReq.onsuccess = (e) => {
  db = e.target.result;
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  loadChats();
  loadCards();
  updateQueueCount();
};

function store(name, mode = 'readonly') {
  return db.transaction(name, mode).objectStore(name);
}

function loadChats() {
  store('chats').getAll().onsuccess = (e) => {
    chats = e.target.result.sort((a, b) => (b.pinned - a.pinned) || (b.updated - a.updated));
    if (!chats.length) return createChat('General');
    if (!currentChatId || !chats.some((c) => c.id === currentChatId)) currentChatId = chats[0].id;
    renderChat();
  };
}

function loadCards() {
  store('cards').getAll().onsuccess = (e) => {
    cards = e.target.result || [];
    if (cardIndex >= cards.length) cardIndex = 0;
  };
}

function createChat(tag = 'General') {
  const chat = {
    id: String(Date.now()),
    title: 'New Chat',
    tag,
    pinned: false,
    updated: Date.now(),
    messages: []
  };
  showAllInChat = false;
  store('chats', 'readwrite').put(chat).onsuccess = () => {
    currentChatId = chat.id;
    loadChats();
  };
}

function renameActiveChat() {
  const chat = activeChat();
  if (!chat) return;
  const nextTitle = prompt('New chat title:', chat.title);
  if (!nextTitle || !nextTitle.trim()) return;
  chat.title = nextTitle.trim();
  chat.updated = Date.now();
  store('chats', 'readwrite').put(chat).onsuccess = () => loadChats();
}

function activeChat() {
  return chats.find((c) => c.id === currentChatId);
}

function updateTokenEstimate() {
  const promptLen = document.getElementById('prompt').value.length;
  const chat = activeChat();
  const histLen = chat ? chat.messages.slice(-MAX_HISTORY_TURNS).reduce((acc, m) => acc + m.text.length, 0) : 0;
  const est = Math.ceil((promptLen + histLen) / 4);
  document.getElementById('estTokens').textContent = `~${est} tok`;
}

function extractFirstCodeBlock(text) {
  const match = String(text).match(/```([a-zA-Z0-9+-]*)\n([\s\S]*?)```/);
  if (!match) return null;
  return { lang: (match[1] || '').toLowerCase(), code: match[2].trim() };
}

function sendSnippetToCodeRun(text) {
  const extracted = extractFirstCodeBlock(text);
  if (!extracted) return;
  if (extracted.lang === 'py' || extracted.lang === 'python') {
    codeState.lang = 'py';
    codeState.py = extracted.code;
  } else if (extracted.lang === 'html' || extracted.lang === 'xml') {
    codeState.lang = 'web';
    codeState.webHtml = extracted.code;
  } else if (extracted.lang === 'css') {
    codeState.lang = 'web';
    codeState.webCss = extracted.code;
  } else {
    codeState.lang = 'js';
    codeState.js = extracted.code;
  }
  localStorage.setItem('mustai_code_v6', JSON.stringify(codeState));
  openDrawer('code', true);
}

function renderWelcomeCard(box) {
  const card = document.createElement('div');
  card.className = 'welcome-card';
  card.innerHTML = `
    <h2>mustAi Engineering &amp; Science Studio</h2>
    <p>Tap <strong>&#9776; Menu</strong> in the top right for CodeRun, CompEng, SciLab, Blueprints, Notes, Cards, Timer, and API Keys.</p>`;
  box.appendChild(card);
}

function renderChat() {
  const box = document.getElementById('chat');
  const chat = activeChat();
  box.innerHTML = '';
  if (!chat) return;

  if (!chat.messages.length) {
    renderWelcomeCard(box);
    updateTokenEstimate();
    return;
  }

  const hiddenCount = Math.max(0, chat.messages.length - DOM_WINDOW_SIZE);
  if (!showAllInChat && hiddenCount > 0) {
    const moreBtn = document.createElement('button');
    moreBtn.type = 'button';
    moreBtn.textContent = `Show ${hiddenCount} earlier messages (low-RAM view)`;
    moreBtn.onclick = () => {
      showAllInChat = true;
      renderChat();
    };
    box.appendChild(moreBtn);
  }

  const startIdx = showAllInChat ? 0 : hiddenCount;
  for (let idx = startIdx; idx < chat.messages.length; idx += 1) {
    const m = chat.messages[idx];
    const el = document.createElement('div');
    el.className = `msg ${m.role === 'user' ? 'user' : 'ai'} ${m.queued ? 'queued' : ''}`;
    const body = document.createElement('div');
    body.textContent = m.text + (m.fileName ? `\n[Attached: ${m.fileName}]` : '');
    el.appendChild(body);

    const meta = document.createElement('div');
    meta.className = 'meta';
    const info = document.createElement('span');
    info.textContent = `${m.provider || m.role} • ${new Date(m.ts).toLocaleTimeString()}`;

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'mini-btn';
    copyBtn.textContent = 'Copy';
    copyBtn.onclick = () => copyText(m.text, copyBtn);

    meta.append(info, copyBtn);

    if (m.role === 'ai') {
      if (extractFirstCodeBlock(m.text)) {
        const runBtn = document.createElement('button');
        runBtn.type = 'button';
        runBtn.className = 'mini-btn';
        runBtn.textContent = 'To CodeRun';
        runBtn.onclick = () => sendSnippetToCodeRun(m.text);
        meta.appendChild(runBtn);
      }

      const toNoteBtn = document.createElement('button');
      toNoteBtn.type = 'button';
      toNoteBtn.className = 'mini-btn';
      toNoteBtn.textContent = '+Note';
      toNoteBtn.onclick = () => {
        quickNote = (quickNote ? quickNote + '\n\n---\n' : '') + m.text;
        localStorage.setItem('mustai_quick_note', quickNote);
        flashBtn(toNoteBtn, 'Saved');
      };
      meta.appendChild(toNoteBtn);

      if (idx > 0) {
        const saveCardBtn = document.createElement('button');
        saveCardBtn.type = 'button';
        saveCardBtn.className = 'mini-btn';
        saveCardBtn.textContent = '+Card';
        saveCardBtn.onclick = () => {
          const prevUser = chat.messages.slice(0, idx).reverse().find((x) => x.role === 'user');
          addFlashcard(prevUser ? prevUser.text.slice(0, 120) : chat.title, m.text.slice(0, 400));
          flashBtn(saveCardBtn, 'Carded');
        };
        meta.appendChild(saveCardBtn);
      }
    }

    el.appendChild(meta);
    box.appendChild(el);
  }
  box.scrollTop = box.scrollHeight;
  updateTokenEstimate();
}

function copyText(text, btn) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(() => flashBtn(btn, 'Copied')).catch(() => fallbackCopy(text, btn));
  } else {
    fallbackCopy(text, btn);
  }
}

function fallbackCopy(text, btn) {
  const ta = document.createElement('textarea');
  ta.value = text;
  document.body.appendChild(ta);
  ta.select();
  document.execCommand('copy');
  ta.remove();
  flashBtn(btn, 'Copied');
}

function flashBtn(btn, label) {
  const prev = btn.textContent;
  btn.textContent = label;
  setTimeout(() => { btn.textContent = prev; }, 1200);
}

function addFlashcard(front, back) {
  const cleanFront = String(front || '').trim();
  const cleanBack = String(back || '').trim();
  if (!cleanFront || !cleanBack) return;
  const card = { id: String(Date.now()) + Math.random().toString(36).slice(2, 6), front: cleanFront, back: cleanBack };
  store('cards', 'readwrite').put(card).onsuccess = () => {
    loadCards();
    if (document.getElementById('drawer').dataset.kind === 'cards') renderCardsDrawer();
  };
}

document.getElementById('fileInput').addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (!file) return;
  if (file.size > 2 * 1024 * 1024) {
    document.getElementById('attachmentBar').textContent = 'File too large for 1 GB RAM mode (max 2 MB).';
    return;
  }
  const reader = new FileReader();
  if (file.type.startsWith('image/')) {
    reader.onload = () => {
      const base64 = String(reader.result).split(',')[1];
      pendingAttachment = { name: file.name, mimeType: file.type, base64, textSnippet: '' };
      document.getElementById('attachmentBar').textContent = `Attached image: ${file.name}`;
    };
    reader.readAsDataURL(file);
  } else {
    reader.onload = () => {
      const snippet = String(reader.result).slice(0, MAX_SNIPPET_CHARS);
      pendingAttachment = { name: file.name, mimeType: 'text/plain', base64: null, textSnippet: snippet };
      document.getElementById('attachmentBar').textContent = `Attached file: ${file.name} (capped to ${MAX_SNIPPET_CHARS} chars)`;
    };
    reader.readAsText(file);
  }
});

function resolveSystemPrompt(mode) {
  if (mode === 'custom') return customPersona || MODES.default;
  return MODES[mode] || MODES.default;
}

async function sendMessage() {
  if (isBusy) return;
  const input = document.getElementById('prompt');
  const raw = input.value.trim();
  if (!raw && !pendingAttachment) return;

  const chat = activeChat();
  const mode = document.getElementById('mode').value;
  const attachment = pendingAttachment;
  const combinedText = attachment && attachment.textSnippet
    ? `${raw || 'Analyze this file:'}\n\n--- File: ${attachment.name} ---\n${attachment.textSnippet}`
    : (raw || 'Describe this image.');

  input.value = '';
  pendingAttachment = null;
  document.getElementById('fileInput').value = '';
  document.getElementById('attachmentBar').textContent = '';
  updateTokenEstimate();

  if (chat.messages.length === 0) chat.title = (raw || attachment.name).slice(0, 32);

  if (!navigator.onLine) {
    chat.messages.push({
      role: 'user',
      text: raw || `Analyze ${attachment.name}`,
      fileName: attachment ? attachment.name : null,
      ts: Date.now(),
      queued: true
    });
    chat.updated = Date.now();
    store('chats', 'readwrite').put(chat);
    store('queue', 'readwrite').add({ chatId: chat.id, text: combinedText, mode });
    renderChat();
    updateQueueCount();
    return;
  }

  chat.messages.push({
    role: 'user',
    text: raw || `Analyze ${attachment.name}`,
    fileName: attachment ? attachment.name : null,
    ts: Date.now()
  });
  chat.updated = Date.now();
  store('chats', 'readwrite').put(chat);
  renderChat();

  isBusy = true;
  try {
    if (mode === 'chain') {
      await runThreeStepChain(chat, combinedText, attachment && attachment.base64 ? attachment : null);
    } else {
      await runProviders(chat, combinedText, resolveSystemPrompt(mode), attachment && attachment.base64 ? attachment : null);
    }
  } finally {
    isBusy = false;
  }
}

async function runThreeStepChain(chat, promptText, imagePart) {
  const draftRes = await requestWithFallback(
    chat,
    `Create an initial structured engineering/science draft for:\n${promptText}`,
    'Draft concise, accurate reasoning, equations, or code.',
    imagePart
  );
  if (!draftRes.ok) {
    pushAiReply(chat, draftRes.error, 'System');
    return;
  }

  const critiqueRes = await requestWithFallback(
    chat,
    `Question:\n${promptText}\n\nInitial Draft:\n${draftRes.text}\n\nAudit for unit errors, electrical/safety hazards, edge cases, or bugs.`,
    'Be an objective reviewer catching errors and safety gaps.',
    null
  );
  if (!critiqueRes.ok) {
    pushAiReply(chat, `[Step 1 Draft - ${draftRes.label}]\n${draftRes.text}\n\n[Chain stopped: ${critiqueRes.error}]`, '3-Step Chain');
    return;
  }

  const finalRes = await requestWithFallback(
    chat,
    `Question:\n${promptText}\n\nDraft:\n${draftRes.text}\n\nCritique:\n${critiqueRes.text}\n\nProduce the final verified solution incorporating valid fixes.`,
    'Produce a clear, accurate, final response.',
    null
  );

  const combined = finalRes.ok
    ? `### 1. Draft (${draftRes.label})\n${draftRes.text}\n\n### 2. Critique (${critiqueRes.label})\n${critiqueRes.text}\n\n### 3. Final Answer (${finalRes.label})\n${finalRes.text}`
    : `### 1. Draft (${draftRes.label})\n${draftRes.text}\n\n### 2. Critique (${critiqueRes.label})\n${critiqueRes.text}\n\n[Final step failed: ${finalRes.error}]`;

  pushAiReply(chat, combined, '3-Step Chain');
}

async function runProviders(chat, promptText, sysInstruction, imagePart) {
  const res = await requestWithFallback(chat, promptText, sysInstruction, imagePart);
  if (res.ok) {
    pushAiReply(chat, res.text, res.label);
  } else {
    pushAiReply(chat, res.error, 'System');
  }
}

async function requestWithFallback(chat, promptText, sysInstruction, imagePart) {
  const history = chat.messages.slice(-MAX_HISTORY_TURNS).map((m) => ({
    role: m.role === 'user' ? 'user' : 'assistant',
    content: m.text
  }));
  if (!history.length || history[history.length - 1].content !== promptText) {
    history.push({ role: 'user', content: promptText });
  }

  const attempts = [];
  if (keys.gemini) {
    for (const model of GEMINI_MODELS) {
      attempts.push({
        label: `Gemini (${model})`,
        run: () => callGemini(keys.gemini, model, sysInstruction, history, promptText, imagePart)
      });
    }
  }
  if (keys.groq && !imagePart) {
    attempts.push({
      label: 'Groq (GPT-OSS-120B)',
      run: () => callOpenAICompat('https://api.groq.com/openai/v1/chat/completions', keys.groq, 'openai/gpt-oss-120b', sysInstruction, history)
    });
    attempts.push({
      label: 'Groq (Qwen3.8-27B)',
      run: () => callOpenAICompat('https://api.groq.com/openai/v1/chat/completions', keys.groq, 'qwen/qwen3.8-27b', sysInstruction, history)
    });
  }
  if (keys.openrouter && !imagePart) {
    attempts.push({
      label: 'OpenRouter',
      run: () => callOpenAICompat('https://openrouter.ai/api/v1/chat/completions', keys.openrouter, 'openrouter/free', sysInstruction, history)
    });
  }
  if (keys.mistral && !imagePart) {
    attempts.push({
      label: 'Mistral',
      run: () => callOpenAICompat('https://api.mistral.ai/v1/chat/completions', keys.mistral, 'mistral-small-latest', sysInstruction, history)
    });
  }

  if (!attempts.length) {
    return { ok: false, error: 'Open Menu -> API Keys and add at least one free API key to send requests.' };
  }

  for (const step of attempts) {
    try {
      const text = await step.run();
      return { ok: true, text, label: step.label };
    } catch (err) {
      console.warn(`${step.label} skipped/limited:`, err.message || err);
    }
  }

  return { ok: false, error: 'All configured providers failed or hit rate limits. Wait a moment or check your API keys.' };
}

function pushAiReply(chat, text, provider) {
  chat.messages.push({ role: 'ai', text, provider, ts: Date.now() });
  chat.updated = Date.now();
  store('chats', 'readwrite').put(chat);
  renderChat();
}

async function callGemini(apiKey, model, sysInstruction, history, latestText, imagePart) {
  const contents = history.slice(0, -1).map((m) => ({
    role: m.role === 'user' ? 'user' : 'model',
    parts: [{ text: m.content }]
  }));
  const parts = [{ text: latestText }];
  if (imagePart) {
    parts.push({ inline_data: { mime_type: imagePart.mimeType, data: imagePart.base64 } });
  }
  contents.push({ role: 'user', parts });

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        system_instruction: { parts: [{ text: sysInstruction }] },
        contents
      })
    }
  );
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!text) throw new Error('Empty response');
  return text;
}

async function callOpenAICompat(url, apiKey, model, sysInstruction, history) {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify({
      model,
      messages: [{ role: 'system', content: sysInstruction }, ...history]
    })
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  const text = data.choices?.[0]?.message?.content;
  if (!text) throw new Error('Empty response');
  return text;
}

function syncQueue() {
  if (!navigator.onLine || isBusy) return;
  store('queue', 'readwrite').getAll().onsuccess = async (e) => {
    const items = e.target.result || [];
    if (!items.length) return;
    store('queue', 'readwrite').clear();
    updateQueueCount();
    isBusy = true;
    try {
      for (const item of items) {
        const chat = chats.find((c) => c.id === item.chatId);
        if (chat) {
          chat.messages.forEach((m) => { if (m.queued) m.queued = false; });
          if (item.mode === 'chain') {
            await runThreeStepChain(chat, item.text, null);
          } else {
            await runProviders(chat, item.text, resolveSystemPrompt(item.mode), null);
          }
        }
      }
    } finally {
      isBusy = false;
    }
  };
}

function updateQueueCount() {
  store('queue').count().onsuccess = (e) => {
    document.getElementById('queueCount').textContent = `Queue: ${e.target.result}`;
  };
}

function runSandboxedFrame(html, css, js) {
  const slot = document.getElementById('frameSlot');
  if (!slot) return;
  slot.innerHTML = '';
  const iframe = document.createElement('iframe');
  iframe.className = 'preview-frame';
  iframe.setAttribute('sandbox', 'allow-scripts');

  const safeJs = String(js).replace(/<\/script>/gi, '<\\/script>');
  iframe.srcdoc = `<!DOCTYPE html><html><head><style>${css}</style></head><body>${html}<script>
    (function(){
      const send=(t,a)=>{try{parent.postMessage({source:'mustai-sandbox',line:t+' '+Array.from(a).map(x=>typeof x==='object'?JSON.stringify(x):String(x)).join(' ')},'*');}catch(_){}};
      console.log=(...a)=>send('[LOG]',a);
      console.warn=(...a)=>send('[WARN]',a);
      console.error=(...a)=>send('[ERR]',a);
      window.onerror=(msg,_,line)=>send('[ERR]',[msg+' (line '+line+')']);
      try { ${safeJs} } catch (e) { send('[ERR]',[e.message||e]); }
    })();
  <\/script></body></html>`;
  slot.appendChild(iframe);
}

async function runPythonOnDemand(pyCode) {
  if (!navigator.onLine && !pyodideInstance) {
    appendConsole('[ERR] Python runtime requires internet on first load (offline JS & Web UI work anytime).');
    return;
  }
  if (pyodideLoading) return;
  try {
    if (!pyodideInstance) {
      pyodideLoading = true;
      appendConsole('[SYS] Loading Pyodide Python runtime (~11 MB, on-demand)...');
      await new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = 'https://cdn.jsdelivr.net/pyodide/v0.26.4/full/pyodide.js';
        s.onload = resolve;
        s.onerror = () => reject(new Error('Failed to load Pyodide script'));
        document.head.appendChild(s);
      });
      pyodideInstance = await window.loadPyodide();
      pyodideLoading = false;
      appendConsole('[SYS] Python 3 ready.');
    }
    pyodideInstance.setStdout({ batched: (msg) => appendConsole('[PY] ' + msg) });
    pyodideInstance.setStderr({ batched: (msg) => appendConsole('[PY-ERR] ' + msg) });
    const result = await pyodideInstance.runPythonAsync(pyCode);
    if (result !== undefined && result !== null) {
      appendConsole('[RET] ' + String(result));
    }
  } catch (err) {
    pyodideLoading = false;
    appendConsole('[ERR] ' + (err.message || err));
  }
}

function renderCodeRunnerDrawer() {
  const drawer = document.getElementById('drawer');
  const lang = codeState.lang || 'js';

  let editorHtml = '';
  if (lang === 'js') {
    editorHtml = `<textarea id="codeSingle" class="code-area" placeholder="Write JavaScript...">${esc(codeState.js)}</textarea>`;
  } else if (lang === 'py') {
    editorHtml = `<textarea id="codeSingle" class="code-area" placeholder="Write Python 3...">${esc(codeState.py)}</textarea>`;
  } else {
    editorHtml = `
      <textarea id="codeHtml" class="code-area" style="min-height:64px" placeholder="HTML...">${esc(codeState.webHtml)}</textarea>
      <textarea id="codeCss" class="code-area" style="min-height:54px" placeholder="CSS...">${esc(codeState.webCss)}</textarea>
      <textarea id="codeJs" class="code-area" style="min-height:64px" placeholder="JavaScript...">${esc(codeState.webJs)}</textarea>`;
  }

  drawer.innerHTML = `
    <div class="panel">
      <div class="row" style="justify-content:space-between;margin-bottom:8px">
        <span class="panel-title" style="margin:0">Code Runner</span>
        <button id="backToMenuBtn" class="mini-btn" type="button">Menu</button>
      </div>
      <div class="row" style="margin-bottom:8px">
        <select id="codeLangSel" aria-label="Language">
          <option value="js" ${lang === 'js' ? 'selected' : ''}>JavaScript (Offline)</option>
          <option value="web" ${lang === 'web' ? 'selected' : ''}>HTML + CSS + JS (Offline)</option>
          <option value="py" ${lang === 'py' ? 'selected' : ''}>Python 3 (On-Demand)</option>
        </select>
        <button id="runCodeBtn" class="primary" type="button">Run</button>
        <button id="resetPresetBtn" type="button">Preset</button>
        <button id="freeRamBtn" class="warn" type="button">Free RAM</button>
      </div>
      ${editorHtml}
      <div id="frameSlot"></div>
      <div id="sandboxConsole" class="mono-out">${esc(consoleLogs.join('\n') || 'Console ready')}</div>
    </div>`;

  document.getElementById('backToMenuBtn').onclick = () => openDrawer('menu', true);

  const persistCurrentEditors = () => {
    if (lang === 'js') {
      codeState.js = document.getElementById('codeSingle').value;
    } else if (lang === 'py') {
      codeState.py = document.getElementById('codeSingle').value;
    } else {
      codeState.webHtml = document.getElementById('codeHtml').value;
      codeState.webCss = document.getElementById('codeCss').value;
      codeState.webJs = document.getElementById('codeJs').value;
    }
    localStorage.setItem('mustai_code_v6', JSON.stringify(codeState));
  };

  document.getElementById('codeLangSel').onchange = (e) => {
    persistCurrentEditors();
    codeState.lang = e.target.value;
    localStorage.setItem('mustai_code_v6', JSON.stringify(codeState));
    renderCodeRunnerDrawer();
  };

  document.getElementById('runCodeBtn').onclick = async () => {
    persistCurrentEditors();
    consoleLogs = [];
    document.getElementById('sandboxConsole').textContent = 'Executing...';
    if (codeState.lang === 'js') {
      runSandboxedFrame('', 'body{display:none}', codeState.js);
    } else if (codeState.lang === 'web') {
      runSandboxedFrame(codeState.webHtml, codeState.webCss, codeState.webJs);
    } else {
      document.getElementById('frameSlot').innerHTML = '';
      await runPythonOnDemand(codeState.py);
    }
  };

  document.getElementById('resetPresetBtn').onclick = () => {
    if (lang === 'js') codeState.js = CODE_PRESETS.js;
    else if (lang === 'py') codeState.py = CODE_PRESETS.py;
    else {
      codeState.webHtml = CODE_PRESETS.webHtml;
      codeState.webCss = CODE_PRESETS.webCss;
      codeState.webJs = CODE_PRESETS.webJs;
    }
    localStorage.setItem('mustai_code_v6', JSON.stringify(codeState));
    renderCodeRunnerDrawer();
  };

  document.getElementById('freeRamBtn').onclick = () => {
    document.getElementById('frameSlot').innerHTML = '';
    consoleLogs = [];
    pyodideInstance = null;
    document.getElementById('sandboxConsole').textContent = 'Sandbox frame & runtime references cleared.';
  };
}

function renderCompEngDrawer() {
  const drawer = document.getElementById('drawer');
  drawer.innerHTML = `
    <div class="row" style="justify-content:space-between;margin-bottom:8px">
      <span class="panel-title" style="margin:0">Computer Engineering Lab</span>
      <button id="backToMenuBtn" class="mini-btn" type="button">Menu</button>
    </div>
    <div class="panel">
      <div class="panel-title">1. Circuit Lab: Ohm's Law &amp; Voltage Divider</div>
      <div class="row" style="margin-bottom:6px">
        <input id="ceVin" type="number" step="any" placeholder="Vin (V)" value="5" />
        <input id="ceR1" type="number" step="any" placeholder="R1 (Ω)" value="1000" />
        <input id="ceR2" type="number" step="any" placeholder="R2 (Ω)" value="2000" />
        <button id="ceCircuitBtn" class="primary" type="button">Solve</button>
      </div>
      <div id="ceCircuitOut" class="mono-out">Enter Vin, R1, R2 for series current, power &amp; Vout</div>
    </div>

    <div class="panel">
      <div class="panel-title">2. RC Filter / Timing Lab (τ = R·C, f_c)</div>
      <div class="row" style="margin-bottom:6px">
        <input id="ceRcR" type="number" step="any" placeholder="R (Ω)" value="10000" />
        <input id="ceRcC" type="number" step="any" placeholder="C (µF)" value="0.1" />
        <button id="ceRcBtn" class="primary" type="button">Compute</button>
      </div>
      <div id="ceRcOut" class="mono-out">Enter R in ohms and C in microfarads (µF)</div>
    </div>

    <div class="panel">
      <div class="panel-title">3. Digital Logic &amp; Bitwise / Base Lab</div>
      <div class="row" style="margin-bottom:6px">
        <select id="ceGateSel">
          <option value="AND">AND</option>
          <option value="OR">OR</option>
          <option value="XOR">XOR</option>
          <option value="NAND">NAND</option>
          <option value="NOR">NOR</option>
        </select>
        <button id="ceGateBtn" type="button">Truth Table</button>
        <input id="ceBaseIn" placeholder="Int (e.g. 42 or 0x2A)" />
        <button id="ceBaseBtn" class="primary" type="button">Base/ASCII</button>
      </div>
      <div id="ceLogicOut" class="mono-out">Ready</div>
    </div>`;

  document.getElementById('backToMenuBtn').onclick = () => openDrawer('menu', true);

  document.getElementById('ceCircuitBtn').onclick = () => {
    const vin = parseFloat(document.getElementById('ceVin').value);
    const r1 = parseFloat(document.getElementById('ceR1').value);
    const r2 = parseFloat(document.getElementById('ceR2').value);
    if (!Number.isFinite(vin) || !Number.isFinite(r1) || !Number.isFinite(r2) || r1 < 0 || r2 < 0 || (r1 + r2) === 0) {
      document.getElementById('ceCircuitOut').textContent = 'Enter valid non-negative resistances with R1 + R2 > 0.';
      return;
    }
    const rTotal = r1 + r2;
    const currentA = vin / rTotal;
    const vout = vin * (r2 / rTotal);
    const powerW = vin * currentA;
    document.getElementById('ceCircuitOut').textContent =
      `R_total: ${rTotal.toFixed(2)} Ω | I: ${(currentA * 1000).toFixed(3)} mA\n` +
      `Vout (across R2): ${vout.toFixed(3)} V | Total Power: ${(powerW * 1000).toFixed(3)} mW`;
  };

  document.getElementById('ceRcBtn').onclick = () => {
    const r = parseFloat(document.getElementById('ceRcR').value);
    const cUf = parseFloat(document.getElementById('ceRcC').value);
    if (!Number.isFinite(r) || !Number.isFinite(cUf) || r <= 0 || cUf <= 0) {
      document.getElementById('ceRcOut').textContent = 'Enter positive values for R (Ω) and C (µF).';
      return;
    }
    const cFarads = cUf * 1e-6;
    const tau = r * cFarads;
    const fc = 1 / (2 * Math.PI * tau);
    document.getElementById('ceRcOut').textContent =
      `Time Constant (τ): ${(tau * 1000).toFixed(4)} ms (5τ ≈ ${(tau * 5000).toFixed(2)} ms)\n` +
      `Cutoff Frequency (-3 dB f_c): ${fc.toFixed(2)} Hz`;
  };

  document.getElementById('ceGateBtn').onclick = () => {
    const g = document.getElementById('ceGateSel').value;
    const evalGate = (a, b) => {
      if (g === 'AND') return a & b;
      if (g === 'OR') return a | b;
      if (g === 'XOR') return a ^ b;
      if (g === 'NAND') return (a & b) ? 0 : 1;
      return (a | b) ? 0 : 1;
    };
    const rows = [[0, 0], [0, 1], [1, 0], [1, 1]].map(([a, b]) => `A=${a}  B=${b}  |  ${g}=${evalGate(a, b)}`);
    document.getElementById('ceLogicOut').textContent = rows.join('\n');
  };

  document.getElementById('ceBaseBtn').onclick = () => {
    const raw = document.getElementById('ceBaseIn').value.trim();
    const n = Number(raw);
    if (!Number.isInteger(n)) {
      document.getElementById('ceLogicOut').textContent = 'Enter a valid integer (decimal or 0x hex).';
      return;
    }
    const sign = n < 0 ? '-' : '';
    const abs = Math.abs(n);
    const ascii = (n >= 32 && n <= 126) ? `'${String.fromCharCode(n)}'` : 'non-printable';
    document.getElementById('ceLogicOut').textContent =
      `DEC: ${n} | BIN: ${sign}${abs.toString(2)} | HEX: ${sign}0x${abs.toString(16).toUpperCase()} | ASCII: ${ascii}`;
  };
}

function parseChemicalFormula(formula) {
  const clean = formula.replace(/\s+/g, '');
  if (!clean || !/^([A-Z][a-z]?\d*)+$/.test(clean)) return null;
  const tokenRegex = /([A-Z][a-z]?)(\d*)/g;
  let total = 0;
  let match;
  while ((match = tokenRegex.exec(clean)) !== null) {
    const el = match[1];
    const count = match[2] ? parseInt(match[2], 10) : 1;
    if (!(el in ATOMIC_MASSES)) return { unknown: el };
    total += ATOMIC_MASSES[el] * count;
  }
  return { mass: total };
}

function renderScienceLabDrawer() {
  const drawer = document.getElementById('drawer');
  drawer.innerHTML = `
    <div class="row" style="justify-content:space-between;margin-bottom:8px">
      <span class="panel-title" style="margin:0">Science Lab</span>
      <button id="backToMenuBtn" class="mini-btn" type="button">Menu</button>
    </div>
    <div class="panel">
      <div class="panel-title">1. Physics Lab: Kinematics (v = u + at, s = ut + ½at²)</div>
      <div class="row" style="margin-bottom:6px">
        <input id="phyU" type="number" step="any" placeholder="u (m/s)" value="0" />
        <input id="phyA" type="number" step="any" placeholder="a (m/s²)" value="9.81" />
        <input id="phyT" type="number" step="any" placeholder="t (s)" value="3" />
        <button id="phyBtn" class="primary" type="button">Solve</button>
      </div>
      <div id="phyOut" class="mono-out">Enter initial velocity u, acceleration a, and time t</div>
    </div>

    <div class="panel">
      <div class="panel-title">2. Chemistry Lab: Molar Mass Parser (e.g. H2SO4, C6H12O6)</div>
      <div class="row" style="margin-bottom:6px">
        <input id="chemFormula" placeholder="Formula (e.g. H2O)" value="C6H12O6" style="flex:1" />
        <input id="chemGrams" type="number" step="any" placeholder="Mass (g)" value="18" />
        <button id="chemBtn" class="primary" type="button">Calculate</button>
      </div>
      <div id="chemOut" class="mono-out">Computes molar mass (g/mol) and moles (n = m/M)</div>
    </div>

    <div class="panel">
      <div class="panel-title">3. Biology Lab: DNA Complement &amp; mRNA Transcription</div>
      <div class="row" style="margin-bottom:6px">
        <input id="bioDna" placeholder="DNA template (A,T,C,G)" value="TACGGTATGCAT" style="flex:1" />
        <button id="bioBtn" class="primary" type="button">Transcribe</button>
      </div>
      <div id="bioOut" class="mono-out">Enter 3'→5' DNA template bases</div>
    </div>`;

  document.getElementById('backToMenuBtn').onclick = () => openDrawer('menu', true);

  document.getElementById('phyBtn').onclick = () => {
    const u = parseFloat(document.getElementById('phyU').value);
    const a = parseFloat(document.getElementById('phyA').value);
    const t = parseFloat(document.getElementById('phyT').value);
    if (!Number.isFinite(u) || !Number.isFinite(a) || !Number.isFinite(t)) {
      document.getElementById('phyOut').textContent = 'Enter valid numbers for u, a, and t.';
      return;
    }
    const v = u + a * t;
    const s = u * t + 0.5 * a * t * t;
    document.getElementById('phyOut').textContent = `Final Velocity (v): ${v.toFixed(3)} m/s | Displacement (s): ${s.toFixed(3)} m`;
  };

  document.getElementById('chemBtn').onclick = () => {
    const formula = document.getElementById('chemFormula').value.trim();
    const grams = parseFloat(document.getElementById('chemGrams').value);
    const parsed = parseChemicalFormula(formula);
    if (!parsed) {
      document.getElementById('chemOut').textContent = 'Use standard element symbols like H2O, NaCl, or C6H12O6.';
      return;
    }
    if (parsed.unknown) {
      document.getElementById('chemOut').textContent = `Element '${parsed.unknown}' not in compact table.`;
      return;
    }
    const moles = Number.isFinite(grams) && grams >= 0 ? (grams / parsed.mass).toFixed(4) : 'N/A';
    document.getElementById('chemOut').textContent = `Molar Mass (${formula}): ${parsed.mass.toFixed(3)} g/mol | Moles: ${moles} mol`;
  };

  document.getElementById('bioBtn').onclick = () => {
    const dna = document.getElementById('bioDna').value.trim().toUpperCase().replace(/\s+/g, '');
    if (!dna || !/^[ATCG]+$/.test(dna)) {
      document.getElementById('bioOut').textContent = 'Enter valid DNA bases using only A, T, C, G.';
      return;
    }
    const compMap = { A: 'T', T: 'A', C: 'G', G: 'C' };
    const rnaMap = { A: 'U', T: 'A', C: 'G', G: 'C' };
    const comp = [...dna].map((b) => compMap[b]).join('');
    const mrna = [...dna].map((b) => rnaMap[b]).join('');
    document.getElementById('bioOut').textContent = `Comp DNA: ${comp}\nmRNA 5'→3': ${mrna}`;
  };
}

function formatClock(totalSec) {
  const safe = Math.max(0, totalSec);
  const mins = String(Math.floor(safe / 60)).padStart(2, '0');
  const secs = String(safe % 60).padStart(2, '0');
  return `${mins}:${secs}`;
}

function setPomoPhase(phase) {
  stopPomo();
  pomoPhase = phase in POMODORO_MODES ? phase : 'focus';
  pomoRemaining = POMODORO_MODES[pomoPhase].seconds;
  renderTimerDrawer();
}

function startPomo() {
  if (pomoRunning) return;
  pomoRunning = true;
  pomoInterval = setInterval(() => {
    pomoRemaining -= 1;
    if (pomoRemaining <= 0) {
      const finishedPhase = pomoPhase;
      stopPomo();
      if (finishedPhase === 'focus') {
        pomoCompleted += 1;
        pomoPhase = pomoCompleted % 4 === 0 ? 'long' : 'short';
      } else {
        pomoPhase = 'focus';
      }
      pomoRemaining = POMODORO_MODES[pomoPhase].seconds;
      notifyPomoDone(finishedPhase);
    }
    if (document.getElementById('drawer').dataset.kind === 'timer') {
      renderTimerDrawer();
    }
  }, 1000);
  renderTimerDrawer();
}

function stopPomo() {
  pomoRunning = false;
  if (pomoInterval) {
    clearInterval(pomoInterval);
    pomoInterval = null;
  }
}

function resetPomo() {
  stopPomo();
  pomoRemaining = POMODORO_MODES[pomoPhase].seconds;
  renderTimerDrawer();
}

function notifyPomoDone(finishedPhase) {
  const msg = finishedPhase === 'focus'
    ? 'Focus session complete. Time for a break.'
    : 'Break over. Ready for a focus session.';
  if ('speechSynthesis' in window) {
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(new SpeechSynthesisUtterance(msg));
  }
}

function renderTimerDrawer() {
  const drawer = document.getElementById('drawer');
  if (!drawer.classList.contains('open') || drawer.dataset.kind !== 'timer') return;
  drawer.innerHTML = `
    <div class="row" style="justify-content:space-between;margin-bottom:8px">
      <span class="panel-title" style="margin:0">Focus Timer</span>
      <button id="backToMenuBtn" class="mini-btn" type="button">Menu</button>
    </div>
    <div class="timer-box">
      <div class="timer-phase">${POMODORO_MODES[pomoPhase].label} • Completed: ${pomoCompleted}</div>
      <div class="timer-clock">${formatClock(pomoRemaining)}</div>
      <div class="row" style="justify-content:center;margin-top:8px">
        <button id="pomoToggleBtn" class="primary" type="button">${pomoRunning ? 'Pause' : 'Start'}</button>
        <button id="pomoResetBtn" type="button">Reset</button>
      </div>
    </div>
    <div class="row">
      <button id="pomoFocusBtn" type="button">25m Focus</button>
      <button id="pomoShortBtn" type="button">5m Break</button>
      <button id="pomoLongBtn" type="button">15m Long</button>
    </div>`;
  document.getElementById('backToMenuBtn').onclick = () => openDrawer('menu', true);
  document.getElementById('pomoToggleBtn').onclick = () => (pomoRunning ? (stopPomo(), renderTimerDrawer()) : startPomo());
  document.getElementById('pomoResetBtn').onclick = resetPomo;
  document.getElementById('pomoFocusBtn').onclick = () => setPomoPhase('focus');
  document.getElementById('pomoShortBtn').onclick = () => setPomoPhase('short');
  document.getElementById('pomoLongBtn').onclick = () => setPomoPhase('long');
}

function renderMainMenuDrawer() {
  const drawer = document.getElementById('drawer');
  drawer.innerHTML = `
    <div class="menu-section">
      <div class="menu-section-title">Labs &amp; Studios</div>
      <div class="menu-grid">
        <button id="mCode" class="primary" type="button">CodeRun</button>
        <button id="mCompEng" type="button">CompEng</button>
        <button id="mSciLab" type="button">SciLab</button>
        <button id="mTpl" type="button">Blueprints</button>
        <button id="mNotes" type="button">Notes</button>
        <button id="mCards" type="button">Cards</button>
      </div>
    </div>

    <div class="menu-section">
      <div class="menu-section-title">Chat &amp; Study</div>
      <div class="menu-grid">
        <button id="mChats" type="button">Chats</button>
        <button id="mNew" type="button">+ Chat</button>
        <button id="mRename" type="button">Rename</button>
        <button id="mAddCard" type="button">+ Card</button>
        <button id="mCalc" type="button">Calc</button>
        <button id="mTimer" type="button">Timer</button>
      </div>
    </div>

    <div class="menu-section">
      <div class="menu-section-title">Export, Voice &amp; Settings</div>
      <div class="menu-grid">
        <button id="mMd" type="button">.MD</button>
        <button id="mTxt" type="button">.TXT</button>
        <button id="mJson" type="button">.JSON</button>
        <button id="mSync" type="button">Sync</button>
        <button id="mRead" type="button">Read</button>
        <button id="mMic" type="button">Mic</button>
        <button id="mPersona" type="button">Persona</button>
        <button id="mKeys" type="button">API Keys</button>
      </div>
    </div>`;

  document.getElementById('mCode').onclick = () => openDrawer('code', true);
  document.getElementById('mCompEng').onclick = () => openDrawer('compeng', true);
  document.getElementById('mSciLab').onclick = () => openDrawer('scilab', true);
  document.getElementById('mTpl').onclick = () => openDrawer('templates', true);
  document.getElementById('mNotes').onclick = () => openDrawer('notes', true);
  document.getElementById('mCards').onclick = () => openDrawer('cards', true);
  document.getElementById('mChats').onclick = () => openDrawer('chats', true);
  document.getElementById('mNew').onclick = () => {
    const tag = prompt('Tag/Folder:', 'General') || 'General';
    createChat(tag);
    closeDrawer();
  };
  document.getElementById('mRename').onclick = () => {
    renameActiveChat();
    closeDrawer();
  };
  document.getElementById('mAddCard').onclick = () => {
    const front = prompt('Flashcard Front (Question/Term):');
    if (!front) return;
    const back = prompt('Flashcard Back (Answer/Definition):');
    if (!back) return;
    addFlashcard(front, back);
  };
  document.getElementById('mCalc').onclick = () => {
    runOfflineCalc();
    closeDrawer();
  };
  document.getElementById('mTimer').onclick = () => openDrawer('timer', true);
  document.getElementById('mMd').onclick = () => exportChat('md');
  document.getElementById('mTxt').onclick = () => exportChat('txt');
  document.getElementById('mJson').onclick = () => exportChat('json');
  document.getElementById('mSync').onclick = syncQueue;
  document.getElementById('mRead').onclick = readLastAi;
  document.getElementById('mMic').onclick = () => {
    closeDrawer();
    startVoiceInput();
  };
  document.getElementById('mPersona').onclick = () => openDrawer('persona', true);
  document.getElementById('mKeys').onclick = () => openDrawer('keys', true);
}

function closeDrawer() {
  const drawer = document.getElementById('drawer');
  drawer.innerHTML = '';
  drawer.classList.remove('open');
}

function openDrawer(kind, forceOpen = false) {
  const drawer = document.getElementById('drawer');
  if (!forceOpen && drawer.dataset.kind === kind && drawer.classList.contains('open')) {
    closeDrawer();
    return;
  }
  drawer.innerHTML = '';
  drawer.dataset.kind = kind;
  drawer.classList.add('open');

  if (kind === 'menu') {
    renderMainMenuDrawer();
  } else if (kind === 'code') {
    renderCodeRunnerDrawer();
  } else if (kind === 'compeng') {
    renderCompEngDrawer();
  } else if (kind === 'scilab') {
    renderScienceLabDrawer();
  } else if (kind === 'keys') {
    drawer.innerHTML = `
      <div class="panel">
        <div class="row" style="justify-content:space-between;margin-bottom:8px">
          <span class="panel-title" style="margin:0">API Keys (stored locally)</span>
          <button id="backToMenuBtn" class="mini-btn" type="button">Menu</button>
        </div>
        <div class="grid">
          <input id="kGemini" placeholder="Google AI Studio API Key" value="${esc(keys.gemini || '')}" />
          <input id="kGroq" placeholder="Groq API Key" value="${esc(keys.groq || '')}" />
          <input id="kOr" placeholder="OpenRouter API Key" value="${esc(keys.openrouter || '')}" />
          <input id="kMistral" placeholder="Mistral API Key" value="${esc(keys.mistral || '')}" />
          <button id="saveKeysBtn" class="primary" type="button">Save Keys</button>
        </div>
      </div>`;
    document.getElementById('backToMenuBtn').onclick = () => openDrawer('menu', true);
    document.getElementById('saveKeysBtn').onclick = () => {
      keys = {
        gemini: document.getElementById('kGemini').value.trim(),
        groq: document.getElementById('kGroq').value.trim(),
        openrouter: document.getElementById('kOr').value.trim(),
        mistral: document.getElementById('kMistral').value.trim()
      };
      localStorage.setItem('mustai_keys', JSON.stringify(keys));
      closeDrawer();
    };
  } else if (kind === 'persona') {
    drawer.innerHTML = `
      <div class="panel">
        <div class="row" style="justify-content:space-between;margin-bottom:8px">
          <span class="panel-title" style="margin:0">Custom Persona</span>
          <button id="backToMenuBtn" class="mini-btn" type="button">Menu</button>
        </div>
        <textarea id="personaArea" class="notes-area">${esc(customPersona)}</textarea>
        <button id="savePersonaBtn" class="primary" type="button">Save Persona</button>
      </div>`;
    document.getElementById('backToMenuBtn').onclick = () => openDrawer('menu', true);
    document.getElementById('savePersonaBtn').onclick = () => {
      customPersona = document.getElementById('personaArea').value.trim() || MODES.default;
      localStorage.setItem('mustai_custom_persona', customPersona);
      closeDrawer();
    };
  } else if (kind === 'templates') {
    drawer.innerHTML = `
      <div class="panel">
        <div class="row" style="justify-content:space-between;margin-bottom:8px">
          <span class="panel-title" style="margin:0">Blueprints</span>
          <button id="backToMenuBtn" class="mini-btn" type="button">Menu</button>
        </div>
        <div class="grid" id="tplList"></div>
      </div>`;
    document.getElementById('backToMenuBtn').onclick = () => openDrawer('menu', true);
    const list = document.getElementById('tplList');
    for (const t of BLUEPRINTS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = t.name;
      btn.onclick = () => {
        const box = document.getElementById('prompt');
        box.value = t.text + box.value;
        box.focus();
        updateTokenEstimate();
        closeDrawer();
      };
      list.appendChild(btn);
    }
  } else if (kind === 'cards') {
    renderCardsDrawer();
  } else if (kind === 'notes') {
    drawer.innerHTML = `
      <div class="panel">
        <div class="row" style="justify-content:space-between;margin-bottom:8px">
          <span class="panel-title" style="margin:0">Offline Quick Notes</span>
          <button id="backToMenuBtn" class="mini-btn" type="button">Menu</button>
        </div>
        <textarea id="quickNoteArea" class="notes-area" placeholder="Jot down circuit specs, formulas, or saved AI replies...">${esc(quickNote)}</textarea>
        <div class="row">
          <button id="saveNoteBtn" class="primary" type="button">Save Note</button>
          <button id="clearNoteBtn" type="button">Clear</button>
        </div>
      </div>`;
    document.getElementById('backToMenuBtn').onclick = () => openDrawer('menu', true);
    document.getElementById('saveNoteBtn').onclick = () => {
      quickNote = document.getElementById('quickNoteArea').value;
      localStorage.setItem('mustai_quick_note', quickNote);
      closeDrawer();
    };
    document.getElementById('clearNoteBtn').onclick = () => {
      quickNote = '';
      localStorage.setItem('mustai_quick_note', '');
      document.getElementById('quickNoteArea').value = '';
    };
  } else if (kind === 'timer') {
    renderTimerDrawer();
  } else {
    drawer.innerHTML = `
      <div class="panel">
        <div class="row" style="justify-content:space-between;margin-bottom:8px">
          <span class="panel-title" style="margin:0">Chats &amp; Folders</span>
          <button id="backToMenuBtn" class="mini-btn" type="button">Menu</button>
        </div>
        <input id="searchChats" placeholder="Search chats or tags..." style="width:100%;margin-bottom:8px" />
        <div id="chatRows"></div>
      </div>`;
    document.getElementById('backToMenuBtn').onclick = () => openDrawer('menu', true);
    document.getElementById('searchChats').oninput = (ev) => renderChatRows(ev.target.value);
    renderChatRows('');
  }
}

function renderCardsDrawer() {
  const drawer = document.getElementById('drawer');
  if (!cards.length) {
    drawer.innerHTML = `
      <div class="panel">
        <div class="row" style="justify-content:space-between;margin-bottom:8px">
          <span class="panel-title" style="margin:0">Flashcards</span>
          <button id="backToMenuBtn" class="mini-btn" type="button">Menu</button>
        </div>
        <p>No offline flashcards yet. Tap <strong>+Card</strong> on any AI reply or <strong>+ Card</strong> in Menu.</p>
      </div>`;
    document.getElementById('backToMenuBtn').onclick = () => openDrawer('menu', true);
    return;
  }
  if (cardIndex >= cards.length) cardIndex = 0;
  const card = cards[cardIndex];
  drawer.innerHTML = `
    <div class="row" style="justify-content:space-between;margin-bottom:8px">
      <span class="panel-title" style="margin:0">Flashcards</span>
      <button id="backToMenuBtn" class="mini-btn" type="button">Menu</button>
    </div>
    <div class="flashcard">
      <div style="font-size:11px;color:#94a3b8;margin-bottom:4px">Card ${cardIndex + 1} of ${cards.length} (${showCardBack ? 'Answer' : 'Prompt'})</div>
      <div>${esc(showCardBack ? card.back : card.front)}</div>
    </div>
    <div class="row">
      <button id="flipCardBtn" class="primary" type="button">Flip</button>
      <button id="prevCardBtn" type="button">Prev</button>
      <button id="nextCardBtn" type="button">Next</button>
      <button id="delCardBtn" type="button">Delete</button>
    </div>`;
  document.getElementById('backToMenuBtn').onclick = () => openDrawer('menu', true);
  document.getElementById('flipCardBtn').onclick = () => { showCardBack = !showCardBack; renderCardsDrawer(); };
  document.getElementById('prevCardBtn').onclick = () => { showCardBack = false; cardIndex = (cardIndex - 1 + cards.length) % cards.length; renderCardsDrawer(); };
  document.getElementById('nextCardBtn').onclick = () => { showCardBack = false; cardIndex = (cardIndex + 1) % cards.length; renderCardsDrawer(); };
  document.getElementById('delCardBtn').onclick = () => {
    store('cards', 'readwrite').delete(card.id).onsuccess = () => {
      showCardBack = false;
      loadCards();
      setTimeout(renderCardsDrawer, 50);
    };
  };
}

function renderChatRows(query) {
  const q = query.trim().toLowerCase();
  const filtered = chats.filter(
    (c) => !q || c.title.toLowerCase().includes(q) || c.tag.toLowerCase().includes(q) ||
      c.messages.some((m) => m.text.toLowerCase().includes(q))
  );
  const container = document.getElementById('chatRows');
  if (!container) return;
  container.innerHTML = '';

  for (const c of filtered) {
    const row = document.createElement('div');
    row.className = 'chat-item';
    const label = document.createElement('span');
    label.textContent = `${c.pinned ? '📌 ' : ''}[${c.tag}] ${c.title}`;
    label.style.flex = '1';
    label.onclick = () => {
      currentChatId = c.id;
      showAllInChat = false;
      renderChat();
      closeDrawer();
    };

    const pinBtn = document.createElement('button');
    pinBtn.type = 'button';
    pinBtn.textContent = c.pinned ? 'Unpin' : 'Pin';
    pinBtn.onclick = () => {
      c.pinned = !c.pinned;
      store('chats', 'readwrite').put(c).onsuccess = () => { loadChats(); renderChatRows(query); };
    };

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.textContent = 'Del';
    delBtn.onclick = () => {
      store('chats', 'readwrite').delete(c.id).onsuccess = () => {
        if (currentChatId === c.id) currentChatId = null;
        loadChats();
        renderChatRows(query);
      };
    };

    row.append(label, pinBtn, delBtn);
    container.appendChild(row);
  }
}

function runOfflineCalc() {
  const expr = prompt('Offline math expression (e.g., (1200 * 0.18) + 45):');
  if (!expr) return;
  const cleaned = expr.replace(/[^0-9+\-*/().%\s]/g, '');
  try {
    const val = Function(`"use strict"; return (${cleaned})`)();
    pushAiReply(activeChat(), `${cleaned} = ${val}`, 'Offline Calc');
  } catch {
    pushAiReply(activeChat(), 'Could not evaluate that expression.', 'Offline Calc');
  }
}

function exportChat(ext) {
  const chat = activeChat();
  if (!chat) return;
  let body = '';
  if (ext === 'json') {
    body = JSON.stringify(chat, null, 2);
  } else if (ext === 'txt') {
    body = `${chat.title} [${chat.tag}]\n\n` + chat.messages.map((m) => `${m.role.toUpperCase()}: ${m.text}`).join('\n\n');
  } else {
    body = `# ${chat.title} (${chat.tag})\n\n` + chat.messages.map((m) => `**${m.role}:** ${m.text}`).join('\n\n');
  }
  const url = URL.createObjectURL(new Blob([body], { type: 'text/plain;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `${chat.title.replace(/[^a-z0-9]+/gi, '_')}.${ext}`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function readLastAi() {
  const chat = activeChat();
  if (!chat || !('speechSynthesis' in window)) return;
  const last = [...chat.messages].reverse().find((m) => m.role === 'ai');
  if (last) {
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(new SpeechSynthesisUtterance(last.text));
  }
}

function startVoiceInput() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) return alert('Speech recognition is not supported on this browser.');
  const rec = new SR();
  rec.lang = 'en-US';
  rec.onresult = (e) => {
    const transcript = e.results?.[0]?.[0]?.transcript || '';
    const box = document.getElementById('prompt');
    box.value = (box.value ? box.value + ' ' : '') + transcript;
    updateTokenEstimate();
  };
  rec.start();
}

function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

function syncNetStatus() {
  const online = navigator.onLine;
  document.getElementById('netState').textContent = online ? 'Online' : 'Offline (Queued)';
  if (online && db) syncQueue();
}

document.getElementById('prompt').addEventListener('input', updateTokenEstimate);
document.getElementById('btnMenu').onclick = () => openDrawer('menu');
document.getElementById('btnSend').onclick = sendMessage;

window.addEventListener('online', syncNetStatus);
window.addEventListener('offline', syncNetStatus);
syncNetStatus();
