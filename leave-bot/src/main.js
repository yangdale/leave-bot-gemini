import { extractText } from './pdf.js';
import { parseFaq } from './faq.js';
import { listModels, generate } from './gemini.js';
import { chatSystem, diffSystem } from './prompt.js';

const $ = id => document.getElementById(id);
const el = { key: $('key'), model: $('model'), keyStatus: $('keyStatus'), msg: $('msg'), chat: $('chat'), q: $('q'), send: $('send'), diffBtn: $('diffBtn'), faq: $('faqList') };
const state = { d26: '', d25: '', history: [], busy: false, verified: false };
const SK = 'gemini_key'; // sessionStorage：關閉分頁即清除

const ready = () => state.verified && state.d26 && state.d25 && !state.busy;
function refresh() {
  const ok = ready();
  el.q.disabled = el.send.disabled = el.diffBtn.disabled = !ok;
  el.faq.querySelectorAll('button').forEach(b => (b.disabled = !ok));
}
const showErr = t => (el.msg.textContent = t || '');

// 金鑰
el.key.value = sessionStorage.getItem(SK) || '';
async function verify() {
  const key = el.key.value.trim();
  if (!key) return (el.keyStatus.textContent = '請先貼上金鑰。');
  el.keyStatus.className = 'status'; el.keyStatus.textContent = '驗證中…';
  try {
    const models = await listModels(key);
    if (!models.length) throw new Error('這把金鑰沒有可用的文字模型。');
    sessionStorage.setItem(SK, key);
    el.model.replaceChildren(...models.map(n => Object.assign(document.createElement('option'), { value: n, textContent: n })));
    el.model.disabled = false;
    state.verified = true;
    el.keyStatus.textContent = '金鑰可用，已載入模型。';
  } catch (e) {
    state.verified = false;
    el.keyStatus.className = 'status err';
    el.keyStatus.textContent = e.message;
  }
  refresh();
}
$('verify').onclick = verify;
$('clearKey').onclick = () => {
  sessionStorage.removeItem(SK);
  el.key.value = '';
  state.verified = false;
  el.model.replaceChildren(Object.assign(document.createElement('option'), { textContent: '請先驗證金鑰' }));
  el.model.disabled = true;
  el.keyStatus.textContent = '金鑰已清除。';
  refresh();
};

// 文件
async function loadDoc(input, statusId, onText) {
  const s = $(statusId), f = input.files[0];
  s.className = 'status';
  if (!f) { onText(''); s.textContent = ''; return refresh(); }
  s.textContent = '讀取中…';
  try {
    const text = await extractText(f);
    if (text.length < 50) throw new Error('讀不到文字，這可能是掃描檔，請改用可選取文字的 PDF。');
    onText(text);
    s.textContent = `已讀取（${text.length} 字）`;
  } catch (e) {
    onText('');
    s.className = 'status err';
    s.textContent = e.message;
  }
  state.history = [];
  refresh();
}
$('f26').onchange = e => loadDoc(e.target, 's26', t => (state.d26 = t));
$('f25').onchange = e => loadDoc(e.target, 's25', t => {
  state.d25 = t;
  const qs = parseFaq(t);
  el.faq.replaceChildren();
  if (!qs.length) {
    el.faq.append(Object.assign(document.createElement('span'), { className: 'hint', textContent: '沒有辨識到「Q1 問題？」格式的題目，仍可直接輸入問題。' }));
  }
  for (const it of qs) {
    const b = Object.assign(document.createElement('button'), { type: 'button', className: 'chip', textContent: `Q${it.no} ${it.question}` });
    b.onclick = () => ask(it.question);
    el.faq.append(b);
  }
});

// 問答
function bubble(role, text) {
  const d = Object.assign(document.createElement('div'), { className: 'm ' + role, textContent: text });
  el.chat.append(d);
  el.chat.scrollTop = el.chat.scrollHeight;
  return d;
}
async function ask(text) {
  text = text.trim();
  if (!text || !ready()) return;
  showErr('');
  state.busy = true; refresh();
  bubble('u', text);
  const wait = bubble('a', '思考中…');
  state.history.push({ role: 'user', parts: [{ text }] });
  try {
    const ans = await generate(el.key.value.trim(), el.model.value, chatSystem(state.d26, state.d25), state.history);
    state.history.push({ role: 'model', parts: [{ text: ans }] });
    wait.textContent = ans;
  } catch (e) {
    state.history.pop();
    wait.remove();
    showErr(e.message);
  }
  state.busy = false; refresh();
  el.q.value = ''; el.q.focus();
}
$('send').onclick = () => ask(el.q.value);
el.q.onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) ask(el.q.value); };

// 差異報告
const STATUS = { 衝突: 'bad', 一致: 'ok', '2026新增': 'new', FAQ獨有: 'only' };
const S = { type: 'STRING' };
const schema = { type: 'ARRAY', items: { type: 'OBJECT', properties: { item: S, rule2026: S, faq2025: S, status: S, note: S }, required: ['item', 'rule2026', 'faq2025', 'status', 'note'] } };
$('diffBtn').onclick = async () => {
  showErr('');
  state.busy = true; refresh();
  $('diffBtn').textContent = '比較中…';
  try {
    const raw = await generate(el.key.value.trim(), el.model.value, diffSystem(state.d26, state.d25), [{ role: 'user', parts: [{ text: '請輸出差異表。' }] }], schema);
    const rows = JSON.parse(raw);
    const t = $('diffTable');
    t.replaceChildren();
    const head = t.createTHead().insertRow();
    ['項目', '2026 辦法', '2025 FAQ', '狀態', '說明'].forEach(h => head.append(Object.assign(document.createElement('th'), { textContent: h })));
    const body = t.createTBody();
    for (const r of rows) {
      const tr = body.insertRow();
      [r.item, r.rule2026, r.faq2025].forEach(v => (tr.insertCell().textContent = v));
      const sc = tr.insertCell();
      sc.append(Object.assign(document.createElement('span'), { className: 'tag ' + (STATUS[r.status] || ''), textContent: r.status }));
      tr.insertCell().textContent = r.note;
    }
    $('diffBox').hidden = false;
    $('diffBox').scrollIntoView({ behavior: 'smooth' });
  } catch (e) {
    showErr(e instanceof SyntaxError ? '差異報告格式有誤，請再按一次。' : e.message);
  }
  $('diffBtn').textContent = '比較兩份文件差異';
  state.busy = false; refresh();
};

if (el.key.value) verify();
refresh();
