import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

// 把 PDF 逐行抽成純文字（line 以 hasEOL 切開）
export async function extractText(file) {
  const data = new Uint8Array(await file.arrayBuffer());
  const pdf = await pdfjs.getDocument({ data, isEvalSupported: false }).promise;
  const lines = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    const tc = await (await pdf.getPage(p)).getTextContent();
    let cur = '';
    for (const it of tc.items) {
      cur += it.str;
      if (it.hasEOL) { lines.push(cur.trim()); cur = ''; }
    }
    if (cur.trim()) lines.push(cur.trim());
  }
  // PDF 常把「見、月、用」存成部首碼位（康熙部首），轉回一般中文字；全形標點不動
  return lines.filter(Boolean).join('\n').replace(/[\u2E80-\u2EFF\u2F00-\u2FDF\uF900-\uFAFF]/g, c => c.normalize('NFKC'));
}
