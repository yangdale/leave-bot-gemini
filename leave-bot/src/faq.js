// 解析「Q1 問題？ 答案…」格式，只取出題目
export function parseFaq(text) {
  const items = [];
  let cur = null;
  for (const line of text.split('\n')) {
    const m = line.match(/^Q\s*(\d+)[\s.:：、]*(.*)$/);
    if (m) { cur = { no: m[1], raw: m[2] }; items.push(cur); }
    else if (cur) cur.raw += line;
  }
  return items
    .map(q => {
      const i = q.raw.search(/[？?]/);
      return { no: q.no, question: (i >= 0 ? q.raw.slice(0, i + 1) : q.raw).trim() };
    })
    .filter(q => q.question);
}
