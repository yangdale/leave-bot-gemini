// 請假條例機器人（Gemini 純前端版）
// 原則：不留紀錄（不 console.log、不存檔、不連後台），Key 只送到 Google。
'use strict';

(function () {
  const API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models/';
  const KEY_STORE = 'gemini_key_session';      // sessionStorage：關閉分頁即清除
  const MAX_TOTAL_BYTES = 15 * 1024 * 1024;    // inline 請求上限約 20MB，base64 會膨脹，保守抓 15MB
  const MAX_HISTORY_TURNS = 6;                 // 只帶最近幾輪對話，省 token

  const $ = (id) => document.getElementById(id);
  const els = {
    apiKey: $('apiKey'), toggleKey: $('toggleKey'), rememberKey: $('rememberKey'), clearKey: $('clearKey'),
    model: $('model'), drop: $('drop'), fileInput: $('fileInput'), fileList: $('fileList'),
    diffBtn: $('diffBtn'), messages: $('messages'), askForm: $('askForm'), question: $('question'),
    askBtn: $('askBtn'), clearChat: $('clearChat'), status: $('status')
  };

  // ---- 狀態（只在記憶體）----
  let docs = [];      // { name, size, base64 }
  let history = [];   // { role: 'user'|'model', text }
  let busy = false;

  // ---- 系統提示 ----
  const SYSTEM_PROMPT = [
    '你是公司的「請假與加班規定問答助理」，只能根據使用者上傳的文件回答，使用繁體中文（台灣用語）。',
    '',
    '【判斷文件優先順序】',
    '1. 先讀每份文件，找出文件本身關於效力優先順序的規定（例如「FAQ 與本辦法不一致時，以本辦法為準」）。',
    '2. 文件沒有寫時：正式規章（辦法、規則）優先於輔助說明（FAQ、問答）；同類文件以較新的版本為準。',
    '',
    '【回答格式】一律使用以下 Markdown 結構：',
    '### 結論',
    '依優先文件給出明確答案，一兩句話。',
    '### 依據',
    '寫出文件名稱與條號，並用 > 引用原文。',
    '### ⚠️ FAQ 不一致',
    '只有當其他文件（例如 FAQ）對同一件事的說法與優先文件不同時才寫這一段：寫出 FAQ 的題號與說法、兩者差在哪裡，並說明依哪一條規定以哪份為準。沒有衝突就整段省略。',
    '### ℹ️ 只有 FAQ 有寫',
    '只有當答案只出現在輔助文件、正式規章沒有規定時才寫這一段，提醒使用者這是輔助說明、不是正式條文。不適用就整段省略。',
    '',
    '【規則】',
    '- 文件裡找不到答案時，直接說「上傳的文件沒有規定這件事」，建議洽人力資源部，不要用一般勞基法知識或猜測補答。',
    '- 不要編造條號、題號、數字。',
    '- 與請假、加班、出勤無關的問題，禮貌說明你只回答這些文件的內容。'
  ].join('\n');

  const DIFF_PROMPT = [
    '請逐條比對所有上傳的文件，找出「同一件事、說法不同」的地方。',
    '',
    '輸出格式：',
    '### 優先順序',
    '說明哪份文件優先，並引用規定優先順序的原文（含條號）。',
    '### 衝突清單',
    '用 Markdown 表格，欄位：| # | 項目 | 正式規章（條號：內容） | 輔助文件（題號：內容） | 以何者為準 |',
    '### 只有輔助文件有寫的項目',
    '條列題號與內容，說明正式規章沒有對應規定。',
    '### 說法一致的項目',
    '簡短條列即可。',
    '',
    '只根據文件內容，不要加入文件以外的規定。'
  ].join('\n');

  // ---- Key 處理 ----
  function loadKey() {
    try {
      const saved = sessionStorage.getItem(KEY_STORE);
      if (saved) { els.apiKey.value = saved; els.rememberKey.checked = true; }
    } catch (e) { /* 無痕或封鎖儲存時略過 */ }
  }
  function syncKeyStore() {
    try {
      if (els.rememberKey.checked && els.apiKey.value.trim()) {
        sessionStorage.setItem(KEY_STORE, els.apiKey.value.trim());
      } else {
        sessionStorage.removeItem(KEY_STORE);
      }
    } catch (e) { /* 略過 */ }
  }
  els.apiKey.addEventListener('input', syncKeyStore);
  els.rememberKey.addEventListener('change', syncKeyStore);
  els.clearKey.addEventListener('click', () => {
    els.apiKey.value = '';
    els.rememberKey.checked = false;
    try { sessionStorage.removeItem(KEY_STORE); } catch (e) { /* 略過 */ }
    setStatus('Key 已清除');
  });
  els.toggleKey.addEventListener('click', () => {
    els.apiKey.type = els.apiKey.type === 'password' ? 'text' : 'password';
  });

  // ---- 檔案處理 ----
  function readAsBase64(file) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => {
        const s = String(r.result);
        resolve(s.slice(s.indexOf(',') + 1));
      };
      r.onerror = () => reject(new Error('讀檔失敗：' + file.name));
      r.readAsDataURL(file);
    });
  }

  async function addFiles(fileList) {
    const files = Array.from(fileList || []);
    for (const f of files) {
      const isPdf = f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
      if (!isPdf) { addMessage('error', '只接受 PDF：' + f.name); continue; }
      if (docs.some((d) => d.name === f.name && d.size === f.size)) continue;
      const total = docs.reduce((s, d) => s + d.size, 0) + f.size;
      if (total > MAX_TOTAL_BYTES) { addMessage('error', 'PDF 總大小超過 15MB，無法加入：' + f.name); continue; }
      try {
        const base64 = await readAsBase64(f);
        docs.push({ name: f.name, size: f.size, base64 });
      } catch (e) {
        addMessage('error', e.message);
      }
    }
    renderFiles();
  }

  function renderFiles() {
    els.fileList.textContent = '';
    docs.forEach((d, i) => {
      const li = document.createElement('li');
      const span = document.createElement('span');
      span.textContent = '📄 ' + d.name + '（' + Math.max(1, Math.round(d.size / 1024)) + ' KB）';
      span.title = d.name;
      const btn = document.createElement('button');
      btn.className = 'ghost';
      btn.type = 'button';
      btn.textContent = '移除';
      btn.addEventListener('click', () => { docs.splice(i, 1); renderFiles(); });
      li.append(span, btn);
      els.fileList.appendChild(li);
    });
    updateButtons();
  }

  els.fileInput.addEventListener('change', (e) => { addFiles(e.target.files); e.target.value = ''; });
  ['dragenter', 'dragover'].forEach((ev) => els.drop.addEventListener(ev, (e) => {
    e.preventDefault(); els.drop.classList.add('over');
  }));
  ['dragleave', 'drop'].forEach((ev) => els.drop.addEventListener(ev, (e) => {
    e.preventDefault(); els.drop.classList.remove('over');
  }));
  els.drop.addEventListener('drop', (e) => addFiles(e.dataTransfer && e.dataTransfer.files));
  // 避免檔案拖到頁面其他地方時被瀏覽器直接開啟
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => e.preventDefault());

  // ---- Gemini 呼叫 ----
  function buildDocParts() {
    const parts = [{ text: '以下是使用者上傳的 ' + docs.length + ' 份文件：' }];
    docs.forEach((d, i) => {
      parts.push({ text: '【文件 ' + (i + 1) + '：' + d.name + '】' });
      parts.push({ inline_data: { mime_type: 'application/pdf', data: d.base64 } });
    });
    return parts;
  }

  async function callGemini(contents) {
    const key = els.apiKey.value.trim();
    const model = els.model.value;
    const res = await fetch(API_BASE + encodeURIComponent(model) + ':generateContent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
        contents,
        generationConfig: { temperature: 0.2 }
      })
    });

    let data = null;
    try { data = await res.json(); } catch (e) { /* 非 JSON 回應 */ }

    if (!res.ok) throw new Error(explainError(res.status, data));

    const cand = data && data.candidates && data.candidates[0];
    if (!cand) {
      const reason = data && data.promptFeedback && data.promptFeedback.blockReason;
      throw new Error(reason ? '請求被 Gemini 擋下（' + reason + '）。' : 'Gemini 沒有回傳內容，請再試一次。');
    }
    const text = ((cand.content && cand.content.parts) || [])
      .filter((p) => typeof p.text === 'string' && !p.thought)
      .map((p) => p.text)
      .join('')
      .trim();
    if (!text) throw new Error('Gemini 沒有回傳文字（結束原因：' + (cand.finishReason || '未知') + '）。');
    return text;
  }

  function explainError(status, data) {
    const msg = (data && data.error && data.error.message) || '';
    if (status === 400 && /api key/i.test(msg)) return 'API Key 無效。請到 AI Studio 建立新的 Key 再貼上。';
    if (status === 400) return '請求格式有誤：' + msg;
    if (status === 401 || status === 403) return 'Key 沒有權限，可能是舊版未加限制的 Key 已被停用，或 Key 的限制不允許這個網站。請到 AI Studio 建立新的 Key。（' + msg + '）';
    if (status === 404) return '找不到這個模型，請改選其他模型。';
    if (status === 429) return '超過免費額度（每分鐘或每日次數），請稍等一下再試，或改用 flash-lite。';
    if (status >= 500) return 'Gemini 伺服器忙碌中，請稍後再試。';
    return '發生錯誤（' + status + '）：' + msg;
  }

  // ---- 問答 ----
  async function ask(question) {
    const historyTurns = history.slice(-MAX_HISTORY_TURNS * 2).map((h) => ({
      role: h.role, parts: [{ text: h.text }]
    }));
    const contents = [
      { role: 'user', parts: buildDocParts() },
      { role: 'model', parts: [{ text: '已讀取文件，請提問。' }] },
      ...historyTurns,
      { role: 'user', parts: [{ text: question }] }
    ];
    return callGemini(contents);
  }

  async function run(label, question, isDiff) {
    if (busy) return;
    if (!els.apiKey.value.trim()) { addMessage('error', '請先輸入 Gemini API Key。'); return; }
    if (!docs.length) { addMessage('error', '請先上傳 PDF。'); return; }
    if (isDiff && docs.length < 2) { addMessage('error', '比對差異需要至少兩份 PDF。'); return; }

    busy = true; updateButtons();
    addMessage('user', label);
    const pending = addMessage('bot', '思考中…');
    setStatus('等待 Gemini 回覆…（' + els.model.value + '）');
    try {
      const answer = await ask(question);
      setBubbleMarkdown(pending, answer);
      if (!isDiff) {
        history.push({ role: 'user', text: question }, { role: 'model', text: answer });
      }
      setStatus('');
    } catch (e) {
      pending.closest('.msg').classList.add('error');
      pending.textContent = e.message || '發生未知錯誤。';
      setStatus('');
    } finally {
      busy = false; updateButtons();
    }
  }

  els.askForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const q = els.question.value.trim();
    if (!q) return;
    els.question.value = '';
    run(q, q, false);
  });
  els.question.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      els.askForm.requestSubmit();
    }
  });
  els.diffBtn.addEventListener('click', () => run('🔍 比對兩份文件差異', DIFF_PROMPT, true));
  els.clearChat.addEventListener('click', () => {
    history = [];
    Array.from(els.messages.children).slice(1).forEach((n) => n.remove());
    setStatus('對話已清除');
  });

  function updateButtons() {
    els.askBtn.disabled = busy;
    els.diffBtn.disabled = busy || docs.length < 2;
  }

  // ---- 畫面 ----
  function addMessage(type, text) {
    const wrap = document.createElement('div');
    wrap.className = 'msg ' + (type === 'user' ? 'user' : type === 'error' ? 'bot error' : 'bot');
    const bubble = document.createElement('div');
    bubble.className = 'bubble';
    bubble.textContent = text;
    wrap.appendChild(bubble);
    els.messages.appendChild(wrap);
    els.messages.scrollTop = els.messages.scrollHeight;
    return bubble;
  }

  function setBubbleMarkdown(bubble, md) {
    bubble.innerHTML = renderMarkdown(md);
    els.messages.scrollTop = els.messages.scrollHeight;
  }

  function setStatus(t) { els.status.textContent = t; }

  // ---- 迷你 Markdown（先跳脫 HTML，再轉格式，避免 XSS）----
  function esc(s) {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function inline(s) {
    return esc(s)
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>');
  }
  function splitRow(line) {
    return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
  }
  function renderMarkdown(md) {
    const lines = md.replace(/\r\n/g, '\n').split('\n');
    const out = [];
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (/^\s*$/.test(line)) { i++; continue; }

      // 表格
      if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) {
        const head = splitRow(line);
        i += 2;
        const rows = [];
        while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) { rows.push(splitRow(lines[i])); i++; }
        out.push('<table><thead><tr>' + head.map((h) => '<th>' + inline(h) + '</th>').join('') +
          '</tr></thead><tbody>' + rows.map((r) => '<tr>' + r.map((c) => '<td>' + inline(c) + '</td>').join('') + '</tr>').join('') +
          '</tbody></table>');
        continue;
      }
      // 標題
      const h = line.match(/^(#{1,6})\s+(.*)$/);
      if (h) { const lv = h[1].length <= 3 ? 'h3' : 'h4'; out.push('<' + lv + '>' + inline(h[2]) + '</' + lv + '>'); i++; continue; }
      // 引用
      if (/^\s*>/.test(line)) {
        const q = [];
        while (i < lines.length && /^\s*>/.test(lines[i])) { q.push(inline(lines[i].replace(/^\s*>\s?/, ''))); i++; }
        out.push('<blockquote>' + q.join('<br>') + '</blockquote>');
        continue;
      }
      // 清單
      if (/^\s*([-*•]|\d+[.)])\s+/.test(line)) {
        const ordered = /^\s*\d+[.)]\s+/.test(line);
        const items = [];
        while (i < lines.length && /^\s*([-*•]|\d+[.)])\s+/.test(lines[i])) {
          items.push('<li>' + inline(lines[i].replace(/^\s*([-*•]|\d+[.)])\s+/, '')) + '</li>'); i++;
        }
        out.push((ordered ? '<ol>' : '<ul>') + items.join('') + (ordered ? '</ol>' : '</ul>'));
        continue;
      }
      // 段落
      const p = [];
      while (i < lines.length && !/^\s*$/.test(lines[i]) && !/^(#{1,6})\s/.test(lines[i]) &&
             !/^\s*>/.test(lines[i]) && !/^\s*([-*•]|\d+[.)])\s+/.test(lines[i]) && !/^\s*\|.*\|\s*$/.test(lines[i])) {
        p.push(inline(lines[i])); i++;
      }
      if (p.length) out.push('<p>' + p.join('<br>') + '</p>'); else i++;
    }
    return out.join('');
  }

  loadKey();
  updateButtons();
})();
