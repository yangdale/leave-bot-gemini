const BASE = 'https://generativelanguage.googleapis.com/v1beta';

async function call(path, key, init = {}) {
  let res;
  try {
    res = await fetch(BASE + path, {
      ...init,
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    });
  } catch {
    throw new Error('無法連線到 Gemini，請檢查網路。');
  }
  if (!res.ok) {
    let detail = '';
    try { detail = (await res.json()).error?.message || ''; } catch {}
    if (res.status === 429) throw new Error('已達免費額度上限。請等一分鐘再試；如果一直失敗，可能是今天的額度用完了。');
    if (res.status === 400 || res.status === 403) throw new Error('金鑰無效、沒有權限，或請求不被接受：' + detail);
    throw new Error(`Gemini 回應錯誤（${res.status}）`);
  }
  return res.json();
}

// 由 API 動態取得可用的文字模型，不寫死名稱
export async function listModels(key) {
  const data = await call('/models?pageSize=100', key);
  const bad = /image|tts|embed|live|audio|robotics|computer|aqa|imagen|veo|learnlm/i;
  const names = (data.models || [])
    .filter(m => (m.supportedGenerationMethods || []).includes('generateContent'))
    .map(m => m.name.replace(/^models\//, ''))
    .filter(n => /gemini/i.test(n) && !bad.test(n));
  const rank = n => (/flash/i.test(n) && !/lite/i.test(n) ? 0 : /flash/i.test(n) ? 1 : 2);
  return names.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

export async function generate(key, model, system, contents, json) {
  const generationConfig = { temperature: 0.2 };
  if (json) {
    generationConfig.responseMimeType = 'application/json';
    generationConfig.responseSchema = json;
  }
  const data = await call(`/models/${encodeURIComponent(model)}:generateContent`, key, {
    method: 'POST',
    body: JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents, generationConfig }),
  });
  const text = (data.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('').trim();
  if (!text) throw new Error('Gemini 沒有回傳內容（可能被安全機制擋下），請換個問法再試。');
  return text;
}
