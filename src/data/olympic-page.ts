// The official Olympic ranking of ijf.org (https://ijf.org/world-ranking/olympic), all categories, best first.
// Since 2026-12 the page loads it in the browser from https://ijf.org/api/v2/Rankings?Type=olympic (JSON, 50 rows
// per page); before, its first 24 rows were server-rendered in the <script id="__NUXT_DATA__"> payload (devalue
// format). parseOlympicPage reads both. See docs/research/olympic-points.md.
import type { CategoryKey, Gender } from '../engine/types';
import { WEIGHTS } from '../engine/rules/categories';

/** One page (50 athletes) of the Olympic ranking JSON of one gender; page 1 = the best. */
export const olympicRankingUrl = (gender: Gender, page: number) =>
  `https://ijf.org/api/v2/Rankings?Type=olympic&Gender=${gender}&Page=${page}`;

export interface OlympicPageRow {
  idPerson: number;
  category: CategoryKey;
  points: number;
  /** Place in the category's Olympic ranking. */
  place: number;
  /** Olympic qualification status code (see OLYMPIC_STATUS_CODES), null when absent. */
  status: number | null;
}

/** Olympic qualification status codes (`ogq.status.idStatus` on the page, `q_status` in the API). */
export const OLYMPIC_STATUS_CODES: Record<number, string> = {
  0: 'Not qualified', 1: 'Qualified', 2: 'Continental quota', 3: 'Qualified* (not the highest ranked of the NOC)',
  4: 'Host nation', 5: 'Returned quota', 10: 'Ineligible', 11: 'Continental quota (undetermined)', 12: 'Team invitation',
  17: 'Undetermined', 18: 'Returned team invitation',
};

const WRAPPERS = new Set(['ShallowReactive', 'Reactive', 'Ref', 'ShallowRef', 'NuxtError']);

/** Rebuilds the object graph of a devalue payload (array of nodes; numbers in containers are node indexes). */
export function reviveDevalue(nodes: unknown[]): unknown {
  const memo = new Map<number, unknown>();
  const at = (i: number): unknown => {
    if (i < 0) return undefined; // -1 undefined, -2 hole, ...
    if (memo.has(i)) return memo.get(i);
    const v = nodes[i];
    if (v === null || typeof v !== 'object') {
      memo.set(i, v);
      return v;
    }
    if (Array.isArray(v)) {
      const tag = v[0];
      if (typeof tag === 'string' && v.length >= 1 && (WRAPPERS.has(tag) || ['EmptyRef', 'EmptyShallowRef', 'Set', 'Map', 'Date'].includes(tag))) {
        let out: unknown;
        if (WRAPPERS.has(tag)) out = at(v[1] as number);
        else if (tag === 'Set') out = v.slice(1).map((x) => at(x as number));
        else if (tag === 'Map') {
          const m: Record<string, unknown> = {};
          for (let k = 1; k + 1 < v.length; k += 2) m[String(at(v[k] as number))] = at(v[k + 1] as number);
          out = m;
        } else if (tag === 'Date') out = v[1];
        memo.set(i, out);
        return out;
      }
      const arr: unknown[] = [];
      memo.set(i, arr);
      for (const x of v) arr.push(at(x as number));
      return arr;
    }
    const obj: Record<string, unknown> = {};
    memo.set(i, obj);
    for (const [k, x] of Object.entries(v)) obj[k] = at(x as number);
    return obj;
  };
  return at(0);
}

interface RawPageRow {
  judoka?: { idJudoka?: number; gender?: string };
  weightCategory?: { name?: string };
  place?: number;
  totalPoints?: number;
  ogq?: { status?: { idStatus?: number } | null } | null;
}

/**
 * The Olympic ranking rows of a Rankings API answer (JSON) or of a server-rendered ranking page (HTML). Throws when
 * there is no Olympic ranking list in it (the source changed): the caller decides what to do without it.
 */
export function parseOlympicPage(text: string): OlympicPageRow[] {
  const { rows, listed } = parseOlympicRankingPage(text);
  if (!listed) throw new Error('olympic ranking: no Olympic ranking list in the answer');
  return rows;
}

/**
 * One page of the Olympic ranking: its rows and whether more pages follow (`hasMore`; a server-rendered HTML page
 * has none). `listed` = the page held list rows (0 on the page after the last). Throws when the text is not an
 * Olympic ranking at all (an error answer, another ranking type, an HTML page without the list).
 */
export function parseOlympicRankingPage(text: string): { rows: OlympicPageRow[]; hasMore: boolean; listed: number } {
  const body = text.trimStart();
  if (body.startsWith('{')) {
    let r: { type?: string; ranking?: { list?: RawPageRow[]; hasMore?: boolean } };
    try {
      r = JSON.parse(body);
    } catch {
      throw new Error('olympic ranking: not JSON');
    }
    if (r?.type !== 'olympic' || !Array.isArray(r.ranking?.list)) throw new Error('olympic ranking: no Olympic ranking list in the answer');
    const list = r.ranking!.list!;
    return { rows: toRows(list), hasMore: r.ranking!.hasMore === true && list.length > 0, listed: list.length };
  }
  const list = listOfPage(text);
  return { rows: toRows(list), hasMore: false, listed: list.length };
}

function listOfPage(html: string): RawPageRow[] {
  const m =/<script[^>]*id="__NUXT_DATA__"[^>]*>([\s\S]*?)<\/script>/.exec(html);
  if (!m) throw new Error('olympic page: no __NUXT_DATA__ payload');
  const root = reviveDevalue(JSON.parse(m[1]) as unknown[]) as {
    vueQueryState?: { queries?: { queryKey?: unknown[]; state?: { data?: { pages?: { body?: { ranking?: { list?: RawPageRow[] } } }[] } } }[] };
  };
  const query = (root?.vueQueryState?.queries ?? []).find((q) => {
    const k = q.queryKey ?? [];
    return k[0] === 'rankings' && k[1] === 'list' && (k[k.length - 1] as { Type?: string } | undefined)?.Type === 'olympic';
  });
  const list = (query?.state?.data?.pages ?? []).flatMap((p) => p.body?.ranking?.list ?? []);
  if (!list.length) throw new Error('olympic page: no Olympic ranking list in the payload');
  return list;
}

function toRows(list: RawPageRow[]): OlympicPageRow[] {
  const out: OlympicPageRow[] = [];
  for (const r of list) {
    const gender = r.judoka?.gender === 'f' ? 'f' : r.judoka?.gender === 'm' ? 'm' : null;
    const weight = r.weightCategory?.name ?? '';
    if (!gender || !WEIGHTS.sen[gender].includes(weight) || !r.judoka?.idJudoka) continue;
    out.push({
      idPerson: Number(r.judoka.idJudoka), category: `sen-${gender}${weight}`, points: Number(r.totalPoints),
      place: Number(r.place), status: r.ogq?.status?.idStatus ?? null,
    });
  }
  return out;
}
