if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}

// Low-RAM settings for 1 GB RAM Android 9 + smooth quota pacing
const DOM_WINDOW_SIZE = 30;
const MAX_HISTORY_TURNS = 6;
const CHUNK_SIZE_CHARS = 7000;
const MAX_FILES_PER_BATCH = 60;
const BATCH_PAUSE_MS = 1200;

const SKIP_DIRS = ['node_modules/', '.git/', 'dist/', 'build/', '__pycache__/'];
const TEXT_EXTS = new Set([
  'txt', 'md', 'csv', 'json', 'js', 'ts', 'jsx', 'tsx', 'py', 'html', 'css',
  'sh', 'c', 'cpp', 'h', 'hpp', 'java', 'xml', 'yaml', 'yml', 'sql', 'ini', 'toml', 'log'
]);

const MODES = {
  default: 'You are mustAi, a sharp, clear, helpful AI assistant. Structure answers cleanly with Markdown.',
  tutor: 'Explain concepts clearly from first principles with intuition and plain examples before technical formulas.',
  coder: 'Write clean, reliable code with clear explanations, edge cases, and practical trade-offs.',
  critic: 'Examine claims, arguments, or code carefully—point out weak spots, edge cases, and stronger alternatives.'
};

const GEMINI_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-4-hydrogen'];

const STARTERS = [
  'Summarize selected files or folder',
  'Find bugs or issues across these files',
  'Explain a concept step by step',
  'Plan a practical build'
];

let db;
let chats = [];
let currentChatId = null;
let showAllInChat = false;
let selectedFiles = [];
let isBusy = false;
let deferredInstallPrompt = null;

// Multiple Gemini API keys + active index
let geminiKeys = JSON.parse(localStorage.getItem('mustai_gemini_keys') || '[]');
let activeKeyIdx = Number(localStorage.getItem('mustai_active_key_idx') || '0');
if (!Array.isArray(geminiKeys)) geminiKeys = [];
if (activeKeyIdx < 0 || activeKeyIdx >= geminiKeys.length) activeKeyIdx = 0;

let customPersona = localStorage.getItem('mustai_custom_persona') || 'Be clear, direct, thoughtful, and practical.';
let webSearchEnabled = localStorage.getItem('mustai_web_search') === '1';

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
});

const openReq = indexedDB.open('mustAiDB', 2);
openReq.onupgradeneeded = (e) => {
  const d = e.target.result;
  if (!d.objectStoreNames.contains('chats')) d.createObjectStore('chats', { keyPath: 'id' });
  if (!d.objectStoreNames.contains('queue')) d.createObjectStore('queue', { keyPath: 'id', autoIncrement: true });
};
openReq.onsuccess = (e) => {
  db = e.target.result;
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  loadChats();
  updateBatchStatus('Batch: idle');
};

function store(name, mode = 'readonly') {
  return db.transaction(name, mode).objectStore(name);
}

function loadChats() {
  store('chats').getAll().onsuccess = (e) => {
    chats = e.target.result.sort((a, b) => (b.pinned - a.pinned) || (b.updated - a.updated));
    if (!chats.length) return createChat();
    if (!currentChatId || !chats.some((c) => c.id === currentChatId)) currentChatId = chats[0].id;
    renderChat();
  };
}

function createChat() {
  const chat = {
    id: String(Date.now()) + '_' + Math.random().toString(36).slice(2, 6),
    title: 'New Chat',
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
  const nextTitle = prompt('Rename chat:', chat.title);
  if (!nextTitle || !nextTitle.trim()) return;
  chat.title = nextTitle.trim();
  chat.updated = Date.now();
  store('chats', 'readwrite').put(chat).onsuccess = () => loadChats();
}

function activeChat() {
  return chats.find((c) => c.id === currentChatId);
}

function updateKeyStatus() {
  const el = document.getElementById('keyStatus');
  if (!geminiKeys.length) {
    el.textContent = 'Keys: 0';
    return;
  }
  if (activeKeyIdx >= geminiKeys.length) activeKeyIdx = 0;
  el.textContent = `Key #${activeKeyIdx + 1}/${geminiKeys.length}`;
}

function updateBatchStatus(text) {
  document.getElementById('batchStatus').textContent = text;
}

function maskKey(k) {
  const s = String(k || '').trim();
  if (s.length <= 8) return '****';
  return `${s.slice(0, 4)}...${s.slice(-4)}`;
}

function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function formatInlineMd(text) {
  let out = esc(text);
  out = out.replace(/`([^`\n]+)`/g, '<code>$1</code>');
  out = out.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  return out;
}

function renderMarkdown(rawText) {
  const src = String(rawText || '').replace(/\r\n/g, '\n');
  const codeBlocks = [];
  const withPlaceholders = src.replace(/```([a-zA-Z0-9+-]*)\n([\s\S]*?)```/g, (_, lang, code) => {
    const idx = codeBlocks.length;
    codeBlocks.push({ lang: lang || 'code', code: code.replace(/\n$/, '') });
    return `\n@@CODEBLOCK_${idx}@@\n`;
  });

  const blocks = withPlaceholders.split(/\n{2,}/);
  const htmlParts = blocks.map((block) => {
    const trimmed = block.trim();
    if (!trimmed) return '';
    const cbMatch = trimmed.match(/^@@CODEBLOCK_(\d+)@@$/);
    if (cbMatch) {
      const cb = codeBlocks[Number(cbMatch[1])];
      if (!cb) return '';
      const encoded = encodeURIComponent(cb.code);
      return `<div class="code-card"><div class="code-head"><span>${esc(cb.lang)}</span><button type="button" class="mini-btn copy-code-btn" data-code="${encoded}">Copy</button></div><pre><code>${esc(cb.code)}</code></pre></div>`;
    }
    if (/^#{1,3}\s+/.test(trimmed)) {
      return `<h3>${formatInlineMd(trimmed.replace(/^#{1,3}\s+/, ''))}</h3>`;
    }
    const lines = trimmed.split('\n');
    if (lines.every((l) => /^\s*[-*]\s+/.test(l))) {
      const items = lines.map((l) => `<li>${formatInlineMd(l.replace(/^\s*[-*]\s+/, ''))}</li>`).join('');
      return `<ul>${items}</ul>`;
    }
    if (lines.every((l) => /^\s*\d+\.\s+/.test(l))) {
      const items = lines.map((l) => `<li>${formatInlineMd(l.replace(/^\s*\d+\.\s+/, ''))}</li>`).join('');
      return `<ol>${items}</ol>`;
    }
    return `<p>${formatInlineMd(trimmed).replace(/\n/g, '<br>')}</p>`;
  });

  return htmlParts.join('');
}

function renderChat() {
  const box = document.getElementById('chat');
  const chat = activeChat();
  box.innerHTML = '';
  if (!chat) return;

  document.getElementById('chatSubtitle').textContent = chat.title;

  if (!chat.messages.length) {
    const hero = document.createElement('div');
    hero.className = 'welcome-box';
    hero.innerHTML = `
      <h2>How can I help?</h2>
      <p>Use <strong>+Files</strong> or <strong>+Folder</strong> for multi-file or folder tasks, or tap <strong>&#9776;</strong> to switch Gemini keys and chats.</p>`;
    const grid = document.createElement('div');
    grid.className = 'chips';
    for (const s of STARTERS) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'chip';
      chip.textContent = s;
      chip.onclick = () => {
        const promptEl = document.getElementById('prompt');
        promptEl.value = s + ': ';
        promptEl.focus();
      };
      grid.appendChild(chip);
    }
    hero.appendChild(grid);
    box.appendChild(hero);
    return;
  }

  const hiddenCount = Math.max(0, chat.messages.length - DOM_WINDOW_SIZE);
  if (!showAllInChat && hiddenCount > 0) {
    const moreBtn = document.createElement('button');
    moreBtn.type = 'button';
    moreBtn.textContent = `Show ${hiddenCount} earlier messages`;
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
    if (m.role === 'ai') {
      body.className = 'ai-body';
      body.innerHTML = renderMarkdown(m.text);
      body.querySelectorAll('.copy-code-btn').forEach((btn) => {
        btn.onclick = () => copyText(decodeURIComponent(btn.dataset.code || ''), btn);
      });
    } else {
      body.textContent = m.text + (m.fileName ? `\n[Files: ${m.fileName}]` : '');
    }
    el.appendChild(body);

    const meta = document.createElement('div');
    meta.className = 'meta';

    const info = document.createElement('span');
    info.textContent = `${m.provider || m.role} • ${new Date(m.ts).toLocaleTimeString()}`;

    const actions = document.createElement('div');
    actions.className = 'msg-actions';

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'mini-btn';
    copyBtn.textContent = 'Copy';
    copyBtn.onclick = () => copyText(m.text, copyBtn);
    actions.appendChild(copyBtn);

    if (m.role === 'ai') {
      const speakBtn = document.createElement('button');
      speakBtn.type = 'button';
      speakBtn.className = 'mini-btn';
      speakBtn.textContent = 'Listen';
      speakBtn.onclick = () => speakText(m.text);

      const deeperBtn = document.createElement('button');
      deeperBtn.type = 'button';
      deeperBtn.className = 'mini-btn';
      deeperBtn.textContent = 'Go Deeper';
      deeperBtn.onclick = () => {
        const promptEl = document.getElementById('prompt');
        promptEl.value = 'Go deeper on that with clear examples and practical details.';
        sendMessage();
      };

      actions.append(speakBtn, deeperBtn);
    }

    meta.append(info, actions);
    el.appendChild(meta);
    box.appendChild(el);
  }
  box.scrollTop = box.scrollHeight;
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

function speakText(text) {
  if (!('speechSynthesis' in window)) return;
  window.speechSynthesis.cancel();
  const plain = String(text).replace(/```[\s\S]*?```/g, ' code block ').replace(/[#*`]/g, '');
  window.speechSynthesis.speak(new SpeechSynthesisUtterance(plain.slice(0, 1200)));
}

function handlePickedFiles(fileList) {
  const bar = document.getElementById('selectionBar');
  const rawArr = Array.from(fileList || []);
  if (!rawArr.length) return;

  const filtered = rawArr.filter((f) => {
    const rel = (f.webkitRelativePath || f.name || '').toLowerCase();
    if (SKIP_DIRS.some((d) => rel.includes(d))) return false;
    return f.size <= 3 * 1024 * 1024;
  }).slice(0, MAX_FILES_PER_BATCH);

  selectedFiles = filtered;
  if (!selectedFiles.length) {
    bar.textContent = 'No supported files under 3 MB found.';
    return;
  }

  const totalKb = Math.round(selectedFiles.reduce((acc, f) => acc + f.size, 0) / 1024);
  bar.innerHTML = `<span>Selected: ${selectedFiles.length} file(s) (~${totalKb} KB)</span><button id="clearSelBtn" class="mini-btn" type="button">Clear</button>`;
  document.getElementById('clearSelBtn').onclick = () => {
    selectedFiles = [];
    document.getElementById('filesInput').value = '';
    document.getElementById('folderInput').value = '';
    bar.textContent = '';
  };
}

document.getElementById('filesInput').addEventListener('change', (e) => handlePickedFiles(e.target.files));
document.getElementById('folderInput').addEventListener('change', (e) => handlePickedFiles(e.target.files));

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = reject;
    r.readAsDataURL(file);
  });
}

function readFileAsText(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = reject;
    r.readAsText(file);
  });
}

function splitTextChunks(text, size) {
  const chunks = [];
  for (let i = 0; i < text.length; i += size) {
    chunks.push(text.slice(i, i + size));
  }
  return chunks.length ? chunks : [''];
}

async function buildBatchJobs(files, instruction) {
  const jobs = [];
  for (const f of files) {
    const labelName = f.webkitRelativePath || f.name;
    if (f.type.startsWith('image/')) {
      const dataUrl = await readFileAsDataUrl(f);
      const base64 = dataUrl.split(',')[1] || '';
      jobs.push({
        label: labelName,
        text: `${instruction}\n\nAnalyze image: ${labelName}`,
        imagePart: base64 ? { mimeType: f.type, base64 } : null
      });
    } else {
      const ext = (f.name.split('.').pop() || '').toLowerCase();
      if (!f.type.startsWith('text/') && !TEXT_EXTS.has(ext)) {
        jobs.push({
          label: labelName,
          text: `${instruction}\n\n[Skipped binary/unrecognized file: ${labelName}, ${f.size} bytes]`,
          imagePart: null
        });
        continue;
      }
      const text = await readFileAsText(f);
      const parts = splitTextChunks(text, CHUNK_SIZE_CHARS);
      parts.forEach((part, idx) => {
        const partTag = parts.length > 1 ? ` (part ${idx + 1}/${parts.length})` : '';
        jobs.push({
          label: `${labelName}${partTag}`,
          text: `${instruction}\n\n--- File: ${labelName}${partTag} ---\n${part}`,
          imagePart: null
        });
      });
    }
  }
  return jobs;
}

function resolveSystemPrompt(mode) {
  if (mode === 'custom') return customPersona || MODES.default;
  return MODES[mode] || MODES.default;
}

function saveChatNow(chat) {
  return new Promise((resolve) => {
    chat.updated = Date.now();
    const req = store('chats', 'readwrite').put(chat);
    req.onsuccess = () => {
      chats = chats.sort((a, b) => (b.pinned - a.pinned) || (b.updated - a.updated));
      resolve();
    };
    req.onerror = () => resolve();
  });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function sendMessage() {
  if (isBusy) return;
  const input = document.getElementById('prompt');
  const raw = input.value.trim();
  const filesToRun = [...selectedFiles];
  if (!raw && !filesToRun.length) return;

  const chat = activeChat();
  if (!chat) return;

  const mode = document.getElementById('mode').value;
  const instruction = raw || 'Analyze and summarize these files carefully.';

  isBusy = true;
  document.getElementById('btnSend').disabled = true;

  input.value = '';
  input.style.height = 'auto';
  selectedFiles = [];
  document.getElementById('filesInput').value = '';
  document.getElementById('folderInput').value = '';
  document.getElementById('selectionBar').textContent = '';

  if (chat.messages.length === 0) {
    chat.title = (raw || `${filesToRun.length} files`).slice(0, 32);
  }

  const summaryNames = filesToRun.map((f) => f.webkitRelativePath || f.name);
  const displayFileMeta = summaryNames.length
    ? (summaryNames.length <= 3 ? summaryNames.join(', ') : `${summaryNames.slice(0, 2).join(', ')} +${summaryNames.length - 2} more`)
    : null;

  try {
    if (!filesToRun.length) {
      const priorHistory = chat.messages.slice(-MAX_HISTORY_TURNS).map((m) => ({
        role: m.role === 'user' ? 'user' : 'assistant',
        content: m.text
      }));

      if (!navigator.onLine) {
        chat.messages.push({ role: 'user', text: instruction, ts: Date.now(), queued: true });
        await saveChatNow(chat);
        store('queue', 'readwrite').add({ chatId: chat.id, text: instruction, mode });
        renderChat();
        updateQueueCount();
        return;
      }

      chat.messages.push({ role: 'user', text: instruction, ts: Date.now() });
      await saveChatNow(chat);
      renderChat();

      const res = await requestWithKeyPool(priorHistory, instruction, resolveSystemPrompt(mode), null);
      chat.messages.push({
        role: 'ai',
        text: res.ok ? res.text : res.error,
        provider: res.ok ? res.label : 'System',
        ts: Date.now()
      });
      await saveChatNow(chat);
      renderChat();
      return;
    }

    if (!navigator.onLine) {
      updateBatchStatus('Batch: queued offline');
      chat.messages.push({
        role: 'user',
        text: instruction,
        fileName: displayFileMeta,
        ts: Date.now(),
        queued: true
      });
      await saveChatNow(chat);
      const jobs = await buildBatchJobs(filesToRun, instruction);
      for (const j of jobs) {
        store('queue', 'readwrite').add({ chatId: chat.id, text: j.text, mode });
      }
      renderChat();
      updateQueueCount();
      return;
    }

    chat.messages.push({
      role: 'user',
      text: instruction,
      fileName: displayFileMeta,
      ts: Date.now()
    });
    await saveChatNow(chat);
    renderChat();

    const jobs = await buildBatchJobs(filesToRun, instruction);
    for (let i = 0; i < jobs.length; i += 1) {
      const job = jobs[i];
      updateBatchStatus(`Batch: ${i + 1}/${jobs.length}`);
      const res = await requestWithKeyPool([], job.text, resolveSystemPrompt(mode), job.imagePart);
      const header = jobs.length > 1 ? `**${job.label}**\n\n` : '';
      chat.messages.push({
        role: 'ai',
        text: header + (res.ok ? res.text : res.error),
        provider: res.ok ? res.label : 'System',
        ts: Date.now()
      });
      await saveChatNow(chat);
      renderChat();
      if (i < jobs.length - 1) await sleep(BATCH_PAUSE_MS);
    }
    updateBatchStatus('Batch: done');
  } finally {
    isBusy = false;
    document.getElementById('btnSend').disabled = false;
  }
}

function getOrderedGeminiKeys() {
  if (!geminiKeys.length) return [];
  const ordered = [];
  for (let offset = 0; offset < geminiKeys.length; offset += 1) {
    const idx = (activeKeyIdx + offset) % geminiKeys.length;
    ordered.push({ idx, key: geminiKeys[idx] });
  }
  return ordered;
}

async function requestWithKeyPool(priorHistory, promptText, sysInstruction, imagePart) {
  const orderedKeys = getOrderedGeminiKeys();
  if (!orderedKeys.length) {
    return { ok: false, error: 'Tap **☰** → **API Keys** and add at least one Gemini API key.' };
  }

  const history = [...priorHistory];
  if (!history.length || history[history.length - 1].content !== promptText) {
    history.push({ role: 'user', content: promptText });
  }

  const errors = [];
  for (const entry of orderedKeys) {
    for (const model of GEMINI_MODELS) {
      try {
        const text = await callGemini(entry.key, model, sysInstruction, history, promptText, imagePart, webSearchEnabled);
        activeKeyIdx = entry.idx;
        localStorage.setItem('mustai_active_key_idx', String(activeKeyIdx));
        updateKeyStatus();
        return { ok: true, text, label: `Gemini Key #${entry.idx + 1} • ${model}` };
      } catch (err) {
        const msg = err.message || String(err);
        errors.push(`Key #${entry.idx + 1} (${model}): ${msg}`);
        if (msg.includes('HTTP 429')) {
          break; // Move immediately to the next Gemini key in the pool
        }
      }
    }
  }

  return {
    ok: false,
    error: `All saved Gemini keys hit rate limits or errors.\n\n${errors.slice(-4).join(' | ')}`
  };
}

async function callGemini(apiKey, model, sysInstruction, history, latestText, imagePart, useSearch) {
  const contents = history.slice(0, -1).map((m) => ({
    role: m.role === 'user' ? 'user' : 'model',
    parts: [{ text: m.content }]
  }));
  const parts = [{ text: latestText }];
  if (imagePart) {
    parts.push({ inline_data: { mime_type: imagePart.mimeType, data: imagePart.base64 } });
  }
  contents.push({ role: 'user', parts });

  const payload = {
    system_instruction: { parts: [{ text: sysInstruction }] },
    contents
  };
  if (useSearch) {
    payload.tools = [{ google_search: {} }];
  }

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }
  );
  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const errJson = await res.json();
      if (errJson?.error?.message) detail += `: ${errJson.error.message}`;
    } catch (_) {}
    throw new Error(detail);
  }
  const data = await res.json();
  const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('').trim();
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
      for (let i = 0; i < items.length; i += 1) {
        const item = items[i];
        updateBatchStatus(`Sync: ${i + 1}/${items.length}`);
        const chat = chats.find((c) => c.id === item.chatId);
        if (chat) {
          chat.messages.forEach((m) => { if (m.queued) m.queued = false; });
          const res = await requestWithKeyPool([], item.text, resolveSystemPrompt(item.mode), null);
          chat.messages.push({
            role: 'ai',
            text: res.ok ? res.text : res.error,
            provider: res.ok ? res.label : 'System',
            ts: Date.now()
          });
          await saveChatNow(chat);
        }
        if (i < items.length - 1) await sleep(BATCH_PAUSE_MS);
      }
      updateBatchStatus('Batch: idle');
      renderChat();
    } finally {
      isBusy = false;
    }
  };
}

function updateQueueCount() {
  store('queue').count().onsuccess = (e) => {
    const n = e.target.result;
    if (n > 0) updateBatchStatus(`Queued: ${n}`);
  };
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
    drawer.innerHTML = `
      <div class="panel">
        <div class="panel-head">
          <span class="panel-title">Menu</span>
          <button id="closeMenuBtn" class="mini-btn" type="button">Close</button>
        </div>
        <div class="menu-grid">
          <button id="mNewChat" class="primary" type="button">+ New Chat</button>
          <button id="mChats" type="button">Chats (${chats.length})</button>
          <button id="mKeys" type="button">Gemini Keys (${geminiKeys.length})</button>
          <button id="mSearchToggle" type="button">${webSearchEnabled ? 'Search: ON' : 'Search: OFF'}</button>
          <button id="mRename" type="button">Rename Chat</button>
          <button id="mExport" type="button">Export .MD</button>
          <button id="mPersona" type="button">Custom Style</button>
          <button id="mInstall" type="button">Download / Install</button>
        </div>
      </div>`;
    document.getElementById('closeMenuBtn').onclick = closeDrawer;
    document.getElementById('mNewChat').onclick = () => { createChat(); closeDrawer(); };
    document.getElementById('mChats').onclick = () => openDrawer('chats', true);
    document.getElementById('mKeys').onclick = () => openDrawer('keys', true);
    document.getElementById('mSearchToggle').onclick = () => {
      webSearchEnabled = !webSearchEnabled;
      localStorage.setItem('mustai_web_search', webSearchEnabled ? '1' : '0');
      openDrawer('menu', true);
    };
    document.getElementById('mRename').onclick = () => { renameActiveChat(); closeDrawer(); };
    document.getElementById('mExport').onclick = () => exportMarkdown();
    document.getElementById('mPersona').onclick = () => openDrawer('persona', true);
    document.getElementById('mInstall').onclick = async () => {
      if (deferredInstallPrompt) {
        deferredInstallPrompt.prompt();
        await deferredInstallPrompt.userChoice.catch(() => {});
        deferredInstallPrompt = null;
        closeDrawer();
      } else {
        alert('Tap your browser menu (⋮) and choose "Install app" or "Add to Home screen".');
      }
    };
  } else if (kind === 'keys') {
    renderKeysDrawer();
  } else if (kind === 'persona') {
    drawer.innerHTML = `
      <div class="panel">
        <div class="panel-head">
          <span class="panel-title">Custom Style</span>
          <button id="backBtn" class="mini-btn" type="button">Menu</button>
        </div>
        <textarea id="personaArea" class="style-area">${esc(customPersona)}</textarea>
        <button id="savePersonaBtn" class="primary" type="button">Save Style</button>
      </div>`;
    document.getElementById('backBtn').onclick = () => openDrawer('menu', true);
    document.getElementById('savePersonaBtn').onclick = () => {
      customPersona = document.getElementById('personaArea').value.trim() || MODES.default;
      localStorage.setItem('mustai_custom_persona', customPersona);
      closeDrawer();
    };
  } else {
    drawer.innerHTML = `
      <div class="panel">
        <div class="panel-head">
          <span class="panel-title">Saved Chats</span>
          <button id="backBtn" class="mini-btn" type="button">Menu</button>
        </div>
        <div id="chatRows"></div>
      </div>`;
    document.getElementById('backBtn').onclick = () => openDrawer('menu', true);
    renderChatRows();
  }
}

function renderKeysDrawer() {
  const drawer = document.getElementById('drawer');
  const rowsHtml = geminiKeys.length
    ? geminiKeys.map((k, i) => `
        <div class="key-row">
          <span class="key-label ${i === activeKeyIdx ? 'active-tag' : ''}">${i === activeKeyIdx ? '● ' : ''}Key #${i + 1}: ${esc(maskKey(k))}</span>
          <button type="button" class="mini-btn use-key-btn" data-idx="${i}">Use</button>
          <button type="button" class="mini-btn del-key-btn" data-idx="${i}">Remove</button>
        </div>`).join('')
    : '<p style="font-size:12.5px;color:#8b9bb4;margin-bottom:8px">No Gemini keys saved yet. Add keys from different projects to switch when one hits quota.</p>';

  drawer.innerHTML = `
    <div class="panel">
      <div class="panel-head">
        <span class="panel-title">Gemini Key Switcher</span>
        <button id="backBtn" class="mini-btn" type="button">Menu</button>
      </div>
      <div class="grid" style="margin-bottom:10px">
        <input id="newGeminiKey" placeholder="Paste a Gemini API key..." />
        <button id="addKeyBtn" class="primary" type="button">Add Key</button>
      </div>
      <div>${rowsHtml}</div>
    </div>`;

  document.getElementById('backBtn').onclick = () => openDrawer('menu', true);
  document.getElementById('addKeyBtn').onclick = () => {
    const val = document.getElementById('newGeminiKey').value.trim();
    if (!val) return;
    geminiKeys.push(val);
    activeKeyIdx = geminiKeys.length - 1;
    localStorage.setItem('mustai_gemini_keys', JSON.stringify(geminiKeys));
    localStorage.setItem('mustai_active_key_idx', String(activeKeyIdx));
    updateKeyStatus();
    renderKeysDrawer();
  };

  drawer.querySelectorAll('.use-key-btn').forEach((btn) => {
    btn.onclick = () => {
      activeKeyIdx = Number(btn.dataset.idx) || 0;
      localStorage.setItem('mustai_active_key_idx', String(activeKeyIdx));
      updateKeyStatus();
      renderKeysDrawer();
    };
  });

  drawer.querySelectorAll('.del-key-btn').forEach((btn) => {
    btn.onclick = () => {
      const idx = Number(btn.dataset.idx);
      geminiKeys.splice(idx, 1);
      if (activeKeyIdx >= geminiKeys.length) activeKeyIdx = 0;
      localStorage.setItem('mustai_gemini_keys', JSON.stringify(geminiKeys));
      localStorage.setItem('mustai_active_key_idx', String(activeKeyIdx));
      updateKeyStatus();
      renderKeysDrawer();
    };
  });
}

function renderChatRows() {
  const container = document.getElementById('chatRows');
  if (!container) return;
  container.innerHTML = '';

  for (const c of chats) {
    const row = document.createElement('div');
    row.className = 'chat-item';
    const label = document.createElement('span');
    label.textContent = `${c.pinned ? '📌 ' : ''}${c.title}`;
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
      store('chats', 'readwrite').put(c).onsuccess = () => { loadChats(); renderChatRows(); };
    };

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.textContent = 'Del';
    delBtn.onclick = () => {
      store('chats', 'readwrite').delete(c.id).onsuccess = () => {
        if (currentChatId === c.id) currentChatId = null;
        loadChats();
        renderChatRows();
      };
    };

    row.append(label, pinBtn, delBtn);
    container.appendChild(row);
  }
}

function exportMarkdown() {
  const chat = activeChat();
  if (!chat) return;
  const body = `# ${chat.title}\n\n` + chat.messages.map((m) => `**${m.role}:** ${m.text}`).join('\n\n');
  const url = URL.createObjectURL(new Blob([body], { type: 'text/markdown;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `${chat.title.replace(/[^a-z0-9]+/gi, '_')}.md`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function syncNetStatus() {
  const online = navigator.onLine;
  document.getElementById('netState').textContent = online ? 'Online' : 'Offline';
  if (online && db) syncQueue();
}

const promptBox = document.getElementById('prompt');
promptBox.addEventListener('input', () => {
  promptBox.style.height = 'auto';
  promptBox.style.height = Math.min(promptBox.scrollHeight, 120) + 'px';
});

document.getElementById('btnMenu').onclick = () => openDrawer('menu');
document.getElementById('btnSend').onclick = sendMessage;

window.addEventListener('online', syncNetStatus);
window.addEventListener('offline', syncNetStatus);
updateKeyStatus();
syncNetStatus();
