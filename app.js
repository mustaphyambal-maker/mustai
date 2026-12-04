if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}

const DOM_WINDOW_SIZE = 35;
const MAX_HISTORY_TURNS = 8;
const MAX_SNIPPET_CHARS = 10000;

const MODES = {
  default: 'You are mustAi, a sharp, clear, helpful AI assistant. Structure answers cleanly with Markdown.',
  tutor: 'Explain concepts clearly from first principles with intuition and plain examples before technical formulas.',
  coder: 'Write clean, reliable code with clear explanations, edge cases, and practical trade-offs.',
  critic: 'Examine claims, arguments, or code carefully—point out weak spots, edge cases, and stronger alternatives.'
};

const GEMINI_MODELS = ['gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.5-flash-lite'];

const STARTERS = [
  'Explain how a topic works clearly',
  'Review or debug code',
  'Plan a practical project step by step',
  'Compare two options and trade-offs'
];

let db;
let chats = [];
let currentChatId = null;
let showAllInChat = false;
let pendingAttachment = null;
let isSending = false;
let deferredInstallPrompt = null;

let keys = JSON.parse(localStorage.getItem('mustai_keys') || '{}');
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
  updateQueueCount();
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

function updateSearchBadge() {
  const el = document.getElementById('searchStatus');
  el.textContent = webSearchEnabled ? 'Search: On' : 'Search: Off';
  el.classList.toggle('on', webSearchEnabled);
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
      <p>Ask a question, attach an image or file, or tap <strong>&#9776;</strong> for chats, web search, and API keys.</p>`;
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
      body.textContent = m.text + (m.fileName ? `\n[Attached: ${m.fileName}]` : '');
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

document.getElementById('fileInput').addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (!file) return;
  if (file.size > 2 * 1024 * 1024) {
    document.getElementById('attachmentBar').textContent = 'File must be 2 MB or smaller.';
    return;
  }
  const reader = new FileReader();
  if (file.type.startsWith('image/')) {
    reader.onload = () => {
      const base64 = String(reader.result).split(',')[1];
      pendingAttachment = { name: file.name, mimeType: file.type, base64, textSnippet: '' };
      document.getElementById('attachmentBar').textContent = `Image attached: ${file.name}`;
    };
    reader.readAsDataURL(file);
  } else {
    reader.onload = () => {
      const snippet = String(reader.result).slice(0, MAX_SNIPPET_CHARS);
      pendingAttachment = { name: file.name, mimeType: 'text/plain', base64: null, textSnippet: snippet };
      document.getElementById('attachmentBar').textContent = `File attached: ${file.name}`;
    };
    reader.readAsText(file);
  }
});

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

async function sendMessage() {
  if (isSending) return;
  const input = document.getElementById('prompt');
  const raw = input.value.trim();
  if (!raw && !pendingAttachment) return;

  const chat = activeChat();
  if (!chat) return;

  const mode = document.getElementById('mode').value;
  const attachment = pendingAttachment;
  const combinedText = attachment && attachment.textSnippet
    ? `${raw || 'Analyze this file:'}\n\n--- ${attachment.name} ---\n${attachment.textSnippet}`
    : (raw || 'Describe this image.');

  isSending = true;
  document.getElementById('btnSend').disabled = true;

  input.value = '';
  input.style.height = 'auto';
  pendingAttachment = null;
  document.getElementById('fileInput').value = '';
  document.getElementById('attachmentBar').textContent = '';

  if (chat.messages.length === 0) {
    chat.title = (raw || attachment.name).slice(0, 32);
  }

  const priorHistory = chat.messages.slice(-MAX_HISTORY_TURNS).map((m) => ({
    role: m.role === 'user' ? 'user' : 'assistant',
    content: m.text
  }));

  try {
    if (!navigator.onLine) {
      chat.messages.push({
        role: 'user',
        text: raw || `Analyze ${attachment.name}`,
        fileName: attachment ? attachment.name : null,
        ts: Date.now(),
        queued: true
      });
      await saveChatNow(chat);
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
    await saveChatNow(chat);
    renderChat();

    const res = await requestWithFallback(
      priorHistory,
      combinedText,
      resolveSystemPrompt(mode),
      attachment && attachment.base64 ? attachment : null
    );

    chat.messages.push({
      role: 'ai',
      text: res.ok ? res.text : res.error,
      provider: res.ok ? res.label : 'System',
      ts: Date.now()
    });
    await saveChatNow(chat);
    renderChat();
  } finally {
    isSending = false;
    document.getElementById('btnSend').disabled = false;
  }
}

async function requestWithFallback(priorHistory, promptText, sysInstruction, imagePart) {
  const history = [...priorHistory];
  if (!history.length || history[history.length - 1].content !== promptText) {
    history.push({ role: 'user', content: promptText });
  }

  const attempts = [];
  if (keys.gemini) {
    for (const model of GEMINI_MODELS) {
      attempts.push({
        label: `Gemini (${model})`,
        run: () => callGemini(keys.gemini, model, sysInstruction, history, promptText, imagePart, webSearchEnabled)
      });
    }
  }
  if (keys.groq && !imagePart) {
    attempts.push({
      label: 'Groq',
      run: () => callOpenAICompat('https://api.groq.com/openai/v1/chat/completions', keys.groq, 'openai/gpt-oss-120b', sysInstruction, history)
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
    return { ok: false, error: 'Tap **☰** → **API Keys** and add your Gemini API key to start.' };
  }

  let lastErr = '';
  for (const step of attempts) {
    try {
      const text = await step.run();
      return { ok: true, text, label: step.label };
    } catch (err) {
      lastErr = err.message || String(err);
      console.warn(`${step.label} failed:`, lastErr);
    }
  }

  return { ok: false, error: `Request failed (${lastErr || 'check API key or quota'}).` };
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
  const candidate = data.candidates?.[0];
  const text = candidate?.content?.parts?.map((p) => p.text || '').join('').trim();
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
  if (!navigator.onLine || isSending) return;
  store('queue', 'readwrite').getAll().onsuccess = async (e) => {
    const items = e.target.result || [];
    if (!items.length) return;
    store('queue', 'readwrite').clear();
    updateQueueCount();
    isSending = true;
    try {
      for (const item of items) {
        const chat = chats.find((c) => c.id === item.chatId);
        if (chat) {
          chat.messages.forEach((m) => { if (m.queued) m.queued = false; });
          const res = await requestWithFallback([], item.text, resolveSystemPrompt(item.mode), null);
          chat.messages.push({
            role: 'ai',
            text: res.ok ? res.text : res.error,
            provider: res.ok ? res.label : 'System',
            ts: Date.now()
          });
          await saveChatNow(chat);
        }
      }
      renderChat();
    } finally {
      isSending = false;
    }
  };
}

function updateQueueCount() {
  store('queue').count().onsuccess = (e) => {
    document.getElementById('queueCount').textContent = `Queue: ${e.target.result}`;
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
          <button id="mSearchToggle" type="button">${webSearchEnabled ? 'Web Search: ON' : 'Web Search: OFF'}</button>
          <button id="mRename" type="button">Rename Chat</button>
          <button id="mExport" type="button">Export .MD</button>
          <button id="mPersona" type="button">Custom Style</button>
          <button id="mKeys" type="button">API Keys</button>
          <button id="mInstall" type="button">Download / Install</button>
        </div>
      </div>`;
    document.getElementById('closeMenuBtn').onclick = closeDrawer;
    document.getElementById('mNewChat').onclick = () => { createChat(); closeDrawer(); };
    document.getElementById('mChats').onclick = () => openDrawer('chats', true);
    document.getElementById('mSearchToggle').onclick = () => {
      webSearchEnabled = !webSearchEnabled;
      localStorage.setItem('mustai_web_search', webSearchEnabled ? '1' : '0');
      updateSearchBadge();
      openDrawer('menu', true);
    };
    document.getElementById('mRename').onclick = () => { renameActiveChat(); closeDrawer(); };
    document.getElementById('mExport').onclick = () => exportMarkdown();
    document.getElementById('mPersona').onclick = () => openDrawer('persona', true);
    document.getElementById('mKeys').onclick = () => openDrawer('keys', true);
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
    drawer.innerHTML = `
      <div class="panel">
        <div class="panel-head">
          <span class="panel-title">API Keys (saved on device)</span>
          <button id="backBtn" class="mini-btn" type="button">Menu</button>
        </div>
        <div class="grid">
          <input id="kGemini" placeholder="Gemini API Key" value="${esc(keys.gemini || '')}" />
          <input id="kGroq" placeholder="Groq API Key (optional)" value="${esc(keys.groq || '')}" />
          <input id="kOr" placeholder="OpenRouter API Key (optional)" value="${esc(keys.openrouter || '')}" />
          <input id="kMistral" placeholder="Mistral API Key (optional)" value="${esc(keys.mistral || '')}" />
          <button id="saveKeysBtn" class="primary" type="button">Save Keys</button>
        </div>
      </div>`;
    document.getElementById('backBtn').onclick = () => openDrawer('menu', true);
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
  document.getElementById('netState').textContent = online ? 'Online' : 'Offline (Queued)';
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
updateSearchBadge();
syncNetStatus();
