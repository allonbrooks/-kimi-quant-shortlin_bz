// 权益快照：按交易日记录各模块总权益，用于净值曲线对比与复盘

export interface SnapPoint {
  date: string; // YYYY-MM-DD
  equity: number;
}

const MAX_POINTS = 400;

export function recordSnap(key: string, equity: number, date?: string): void {
  if (!(equity > 0)) return;
  const d = date ?? new Date().toISOString().slice(0, 10);
  try {
    const arr = loadSnaps(key);
    const last = arr[arr.length - 1];
    if (last && last.date === d) {
      last.equity = equity; // 当日多次记录覆盖为最新
    } else {
      arr.push({ date: d, equity });
    }
    if (arr.length > MAX_POINTS) arr.splice(0, arr.length - MAX_POINTS);
    localStorage.setItem(key, JSON.stringify(arr));
  } catch {
    /* ignore */
  }
}

export function loadSnaps(key: string): SnapPoint[] {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr.filter(
      (p): p is SnapPoint =>
        !!p && typeof p.date === 'string' && typeof p.equity === 'number',
    );
  } catch {
    return [];
  }
}
