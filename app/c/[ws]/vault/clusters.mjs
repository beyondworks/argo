// 기억 구(memory-sphere.jsx)에 넣을 묶음 — Argo 기억 데이터로 만든다(에이미는 서버가 묶음을 준다, Argo는 아직 없어 화면에서 만든다).
//  · 노트: 제목 끝 번호를 뗀 주제(「브랜드 톤 9」 → 「브랜드 톤」)로 묶는다. 한 개뿐인 주제는 「노트」 한 묶음에 모은다.
//  · 산출물: 프로젝트(폴더)마다 한 묶음. · 일지·대화: 각각 한 묶음.
//  · 많으면 큰 묶음부터 MAX개, 나머지는 「기타」로.
export const PALETTE = ['#8bd17c', '#a78bfa', '#f59e7b', '#5ec8e5', '#f472b6', '#facc15', '#60a5fa', '#34d399', '#fb7185', '#c084fc'];
export const MAX_CLUSTERS = 18;

export const topicOf = (title = '') => String(title).replace(/[\s_-]*\(?\d+\)?$/, '').trim() || String(title).trim();

export function clustersFromDocs(docs = [], projects = [], names = {}) {
  const n = { notes: '노트', journal: '일지', conversations: '대화', other: '기타', ...names };
  const groups = new Map(); // key → { name, ids }
  const add = (key, name, rel) => { if (!groups.has(key)) groups.set(key, { key, name, ids: [] }); groups.get(key).ids.push(rel); };
  const notes = docs.filter((d) => d.dir === 'notes');
  const byTopic = new Map();
  for (const d of notes) { const k = topicOf(d.title); if (!byTopic.has(k)) byTopic.set(k, []); byTopic.get(k).push(d.rel); }
  for (const [k, rels] of byTopic) for (const rel of rels) (rels.length > 1 ? add(`topic:${k}`, k, rel) : add('notes', n.notes, rel));
  for (const d of docs.filter((x) => x.dir === 'journal')) add('journal', n.journal, d.rel);
  for (const d of docs.filter((x) => x.dir !== 'notes' && x.dir !== 'journal')) add('conversations', n.conversations, d.rel);
  for (const p of projects) { const k = p.project || n.other; add(`project:${k}`, k, p.rel); }
  let list = [...groups.values()].sort((a, b) => b.ids.length - a.ids.length || a.name.localeCompare(b.name, 'ko'));
  if (list.length > MAX_CLUSTERS) {
    const rest = list.slice(MAX_CLUSTERS - 1);
    list = [...list.slice(0, MAX_CLUSTERS - 1), { key: 'other', name: n.other, ids: rest.flatMap((g) => g.ids) }];
  }
  return list.map((g, i) => ({ ...g, color: PALETTE[i % PALETTE.length] }));
}
