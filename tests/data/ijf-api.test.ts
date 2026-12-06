import { describe, it, expect, vi, afterEach } from 'vitest';
import { apiGet, getCompetitionInfo, getContests, getOfficialRanking, IjfApiError } from '../../src/data/ijf-api';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('apiGet', () => {
  it('builds params[...] query and returns the body', async () => {
    const f = vi.fn(async () => json([{ a: 1 }]));
    vi.stubGlobal('fetch', f);
    const r = await apiGet('x.y', { id_competition: 5 });
    expect(r).toEqual([{ a: 1 }]);
    const url = decodeURIComponent(String((f.mock.calls[0] as unknown[])[0]));
    expect(url).toContain('params[action]=x.y');
    expect(url).toContain('params[id_competition]=5');
  });

  it('throws IjfApiError on an {error} body', async () => {
    vi.stubGlobal('fetch', async () => json({ error: 'unknown action 3' }));
    await expect(apiGet('nope')).rejects.toThrow(IjfApiError);
    await expect(apiGet('nope')).rejects.toThrow(/unknown action/);
  });

  it('throws IjfApiError on HTTP error', async () => {
    vi.stubGlobal('fetch', async () => new Response('x', { status: 500 }));
    await expect(apiGet('a')).rejects.toThrow(/HTTP 500/);
  });

  it('throws IjfApiError on non-JSON body', async () => {
    vi.stubGlobal('fetch', async () => new Response('<html>', { status: 200 }));
    await expect(apiGet('a')).rejects.toBeInstanceOf(IjfApiError);
  });

  it('throws IjfApiError on network failure', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('fetch failed');
    });
    await expect(apiGet('a')).rejects.toBeInstanceOf(IjfApiError);
  });

  it('aborts and throws IjfApiError after 30 s', async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      'fetch',
      (_u: string, init: RequestInit) =>
        new Promise((_res, rej) => {
          init.signal!.addEventListener('abort', () =>
            rej(Object.assign(new Error('aborted'), { name: 'AbortError' })),
          );
        }),
    );
    const p = apiGet('slow');
    const assertion = expect(p).rejects.toThrow(/Timeout/);
    await vi.advanceTimersByTimeAsync(30_000);
    await assertion;
  });
});

describe('getCompetitionInfo', () => {
  it('returns null for an unused id', async () => {
    vi.stubGlobal('fetch', async () => json({ error: 'info.error.id_competition_not_exists' }));
    expect(await getCompetitionInfo(9999999)).toBeNull();
  });

  it('returns null for an object without id_competition', async () => {
    vi.stubGlobal('fetch', async () => json({}));
    expect(await getCompetitionInfo(1)).toBeNull();
  });

  it('rethrows other API errors', async () => {
    vi.stubGlobal('fetch', async () => json({ error: 'boom' }));
    await expect(getCompetitionInfo(1)).rejects.toBeInstanceOf(IjfApiError);
  });

  it('returns the info object', async () => {
    vi.stubGlobal('fetch', async () => json({ id_competition: '3157', name: 'X' }));
    expect((await getCompetitionInfo(3157))?.id_competition).toBe('3157');
  });
});

describe('getContests', () => {
  it('unwraps {contests} and accepts bare arrays', async () => {
    vi.stubGlobal('fetch', async () => json({ contests: [{ id_fight: '1' }] }));
    expect(await getContests(1)).toHaveLength(1);
    vi.stubGlobal('fetch', async () => json([{ id_fight: '1' }, { id_fight: '2' }]));
    expect(await getContests(1)).toHaveLength(2);
  });
});

describe('getOfficialRanking', () => {
  const row = (i: number) => ({ id_person: String(i), id_age: '9', id_weight: '60', place: String(i), sum_points: '1' });
  const page = (rows: ReturnType<typeof row>[], total: number, totalPages: number, current = 1) =>
    json({ feed: rows, meta: { pagination: { total, total_pages: totalPages, current_page: current, per_page: 1000, count: rows.length } } });
  const pageOf = (url: unknown) => Number(new URL(String(url)).searchParams.get('params[page]'));

  it('asks for one id_age and returns the feed when it is complete', async () => {
    const f = vi.fn(async () => page([row(1), row(2)], 2, 1));
    vi.stubGlobal('fetch', f);
    expect(await getOfficialRanking(9)).toHaveLength(2);
    const url = decodeURIComponent(String((f.mock.calls[0] as unknown[])[0]));
    expect(url).toContain('params[id_age]=9');
    expect(url).toContain('params[page]=1');
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('reads every page (the API answers at most 1000 rows per request)', async () => {
    const all = Array.from({ length: 2500 }, (_, i) => row(i + 1));
    const f = vi.fn(async (url: unknown) => {
      const p = pageOf(url);
      return page(all.slice((p - 1) * 1000, p * 1000), 2500, 3, p);
    });
    vi.stubGlobal('fetch', f);
    const rows = await getOfficialRanking(9);
    expect(rows).toHaveLength(2500);
    expect(f).toHaveBeenCalledTimes(3);
    expect(rows[2499].id_person).toBe('2500');
  });

  it('a row repeated across pages counts once', async () => {
    const f = vi.fn(async (url: unknown) => (pageOf(url) === 1 ? page([row(1), row(2)], 3, 2, 1) : page([row(2), row(3)], 3, 2, 2)));
    vi.stubGlobal('fetch', f);
    expect((await getOfficialRanking(9)).map((r) => r.id_person)).toEqual(['1', '2', '3']);
  });

  it('throws when the pages hold fewer rows than the reported total (truncated)', async () => {
    vi.stubGlobal('fetch', async () => page([row(1)], 5, 1));
    await expect(getOfficialRanking(9)).rejects.toThrow(/1 rows of 5, truncated/);
  });

  it('throws when a later page comes back empty', async () => {
    vi.stubGlobal('fetch', async (url: unknown) => (pageOf(url) === 1 ? page([row(1)], 2, 2) : page([], 2, 2, 2)));
    await expect(getOfficialRanking(9)).rejects.toThrow(/truncated/);
  });

  it('throws when the answer has no total (completeness unknown)', async () => {
    vi.stubGlobal('fetch', async () => json({ feed: [row(1)] }));
    await expect(getOfficialRanking(9)).rejects.toThrow(/truncated/);
  });
});
