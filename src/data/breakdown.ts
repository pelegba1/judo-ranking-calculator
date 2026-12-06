import type { AgeGroup } from '../engine/types';

export interface BreakdownRow {
  date: string; // ISO yyyy-mm-dd
  placeLabel: string;
  competitionName: string;
  competitionCode: string | null;
  points: number;
  percent: 100 | 50;
}

export interface BreakdownPage {
  rankedOn: string; // ISO yyyy-mm-dd
  age: AgeGroup;
  rows: BreakdownRow[];
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function decode(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)));
}

function isoFromText(text: string): string {
  const m = /([A-Z][a-z]{2})[a-z]*\.? (\d{1,2}), (\d{4})/.exec(text);
  const mi = m ? MONTHS.indexOf(m[1]) : -1;
  if (!m || mi < 0) throw new Error(`Unparseable date: ${text}`);
  return `${m[3]}-${String(mi + 1).padStart(2, '0')}-${m[2].padStart(2, '0')}`;
}

interface PayloadEntry {
  points: number;
  place: string;
  name: string;
  code: string;
}

/**
 * Ranking entries ({points, place, competition:{name, externalId}}) from the Nuxt
 * devalue payload (flat array with index refs).
 */
function payloadEntries(html: string): PayloadEntry[] {
  const m = /<script[^>]*id="__NUXT_DATA__"[^>]*>([\s\S]*?)<\/script>/.exec(html);
  if (!m) throw new Error('Breakdown page: __NUXT_DATA__ payload missing');
  let arr: unknown[];
  try {
    arr = JSON.parse(m[1]) as unknown[];
  } catch (e) {
    throw new Error(`Breakdown page: payload not parseable (${e instanceof Error ? e.message : e})`);
  }
  if (!Array.isArray(arr)) throw new Error('Breakdown page: payload is not an array');
  const isObj = (v: unknown): v is Record<string, number> =>
    !!v && typeof v === 'object' && !Array.isArray(v);
  const out: PayloadEntry[] = [];
  for (const v of arr) {
    if (!isObj(v) || !('points' in v) || !('place' in v) || !('competition' in v)) continue;
    const comp = arr[v.competition];
    if (!isObj(comp) || !('externalId' in comp) || !('name' in comp)) continue;
    const points = arr[v.points];
    const place = arr[v.place];
    const name = arr[comp.name];
    const code = arr[comp.externalId];
    if (
      typeof points === 'number' &&
      typeof place === 'string' &&
      typeof name === 'string' &&
      typeof code === 'string'
    ) {
      out.push({ points, place, name, code });
    }
  }
  return out;
}

const AGES: Record<string, AgeGroup> = { Seniors: 'sen', Juniors: 'jun', Cadets: 'cad' };

const visibleBody = (html: string) => html
  .replace(/<style[\s\S]*?<\/style>/g, '')
  .replace(/<script[\s\S]*?<\/script>/g, '');

function rankedOnOf(body: string): { rankedOn: string; age: AgeGroup; at: number } {
  const ranked = /Ranked on ([A-Z][a-z]{2} \d{1,2}, \d{4})/.exec(body);
  if (!ranked) throw new Error('Breakdown page: "Ranked on" not found');
  const ageM = /data-slot="label"[^>]*>(Seniors|Juniors|Cadets)</.exec(body.slice(ranked.index));
  if (!ageM) throw new Error('Breakdown page: age label not found');
  return { rankedOn: isoFromText(ranked[1]), age: AGES[ageM[1]], at: ranked.index };
}

/**
 * Only the date of the official list the page shows and its age group (from the visible text). Needs no payload:
 * since 2026-12 the pages no longer embed the entries parseBreakdownPage matches its rows on.
 */
export function parseBreakdownDate(html: string): { rankedOn: string; age: AgeGroup } {
  const { rankedOn, age } = rankedOnOf(visibleBody(html));
  return { rankedOn, age };
}

export function parseBreakdownPage(html: string): BreakdownPage {
  const body = visibleBody(html);
  const { rankedOn, age } = rankedOnOf(body);

  const rowRe =
    /<span class="order-1[^>]*>([^<]*)<\/span><span class="order-2[^>]*>([^<]*)<\/span><span class="order-3[^>]*>([^<]*)<\/span><span class="order-4[^>]*>[^<]*<\/span><span class="order-5[^>]*>\s*(\d+)\s*\((\d+)%\)/g;
  const rows: BreakdownRow[] = [];
  for (const m of body.matchAll(rowRe)) {
    const percent = Number(m[5]);
    if (percent !== 100 && percent !== 50) throw new Error(`Unexpected percent ${percent}`);
    const competitionName = decode(m[3].trim());
    rows.push({
      date: isoFromText(m[1]),
      placeLabel: decode(m[2].trim()),
      competitionName,
      competitionCode: null,
      points: Number(m[4]),
      percent,
    });
  }
  if (rows.length === 0) throw new Error('Breakdown page: no rows parsed (markup changed?)');

  // The payload also holds other ranking entries, so match each row on
  // (name, points, place); distinct codes for one key means we cannot tell, so fail.
  const entries = payloadEntries(html);
  for (const r of rows) {
    const codes = new Set(
      entries
        .filter((e) => e.name === r.competitionName && e.points === r.points && e.place === r.placeLabel)
        .map((e) => e.code),
    );
    if (codes.size !== 1) {
      throw new Error(
        `Breakdown page: ${codes.size} candidate codes for "${r.competitionName}" (${r.placeLabel}, ${r.points})`,
      );
    }
    r.competitionCode = [...codes][0];
  }
  return { rankedOn, age, rows };
}
