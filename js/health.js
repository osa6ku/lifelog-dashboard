// 3-81: 睡眠・運動（歩数メイン）サマリータブ

function buildRecentDateList(daysCount, baseDateIso) {
  const base = baseDateIso
    ? new Date(`${baseDateIso}T00:00:00+09:00`)
    : new Date(`${getLocalTodayIso()}T00:00:00+09:00`);
  const list = [];
  for (let i = 0; i < daysCount; i++) {
    const dt = new Date(base.getTime() - i * 86400000);
    const y = dt.getUTCFullYear();
    const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
    const d = String(dt.getUTCDate()).padStart(2, '0');
    // base is JST midnight (+09:00), add 9h to read JST calendar date in UTC fields
    const jst = new Date(dt.getTime() + 9 * 3600000);
    const jy = jst.getUTCFullYear();
    const jm = String(jst.getUTCMonth() + 1).padStart(2, '0');
    const jd = String(jst.getUTCDate()).padStart(2, '0');
    const weekdays = ['日', '月', '火', '水', '木', '金', '土'];
    const wd = weekdays[jst.getUTCDay()] || '';
    list.push({ date: `${jy}-${jm}-${jd}`, weekday: wd, _fallback: `${y}-${m}-${d}` });
  }
  return list;
}

function parseHmToMinutes(hm) {
  const s = String(hm || '').trim();
  const m = s.match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (!isFinite(hh) || !isFinite(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
  return hh * 60 + mm;
}

function formatMinutesToHm(totalMinutes) {
  const norm = ((Math.round(totalMinutes) % 1440) + 1440) % 1440;
  const hh = Math.floor(norm / 60);
  const mm = norm % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

/**
 * 日またぎ（23時台と0時・1時台など）を考慮した平均時刻計算。
 * pivotMinutes（既定 18:00 = 1080分）を基準とした経過分数で平均し、24時間で折り返す。
 * 例: 23:00 (1380) と 01:00 (60 -> 1500) の平均 => 1440 % 1440 = 00:00
 */
function computeAverageTimeHm(hmList, pivotMinutes = 18 * 60) {
  const shifted = [];
  (hmList || []).forEach(hm => {
    const mins = parseHmToMinutes(hm);
    if (mins === null) return;
    shifted.push(mins < pivotMinutes ? mins + 1440 : mins);
  });
  if (shifted.length === 0) return '';
  const avg = shifted.reduce((s, v) => s + v, 0) / shifted.length;
  return formatMinutesToHm(avg);
}

function buildHealthByDateMap(entries) {
  const map = {};
  (entries || []).forEach(d => {
    if (!d || !d.date) return;
    const sw = d.sleepWorkout;
    if (!sw || typeof sw !== 'object') return;
    const key = String(d.date).slice(0, 10);
    if (!map[key]) map[key] = { sleep: null, steps: null, workouts: [] };
    if (sw.sleep && typeof sw.sleep === 'object') {
      const mins = Number(sw.sleep.minutes);
      const deep = Number(sw.sleep.deepMinutes || 0);
      if (isFinite(mins) && (mins > 0 || (isFinite(deep) && deep > 0))) {
        if (!map[key].sleep) {
          map[key].sleep = {
            minutes: Math.round(mins),
            deepMinutes: isFinite(deep) && deep > 0 ? Math.round(deep) : 0,
            start: String(sw.sleep.start || '').trim(),
            end: String(sw.sleep.end || '').trim(),
            score: (sw.sleep.score !== null && sw.sleep.score !== undefined && sw.sleep.score !== '' && isFinite(Number(sw.sleep.score)))
              ? Number(sw.sleep.score)
              : null,
          };
        }
      }
    }
    if (sw.steps !== null && sw.steps !== undefined && sw.steps !== '' && isFinite(Number(sw.steps)) && Number(sw.steps) >= 0) {
      const st = Math.round(Number(sw.steps));
      if (map[key].steps === null || st > map[key].steps) {
        map[key].steps = st;
      }
    }
    if (Array.isArray(sw.workouts) && sw.workouts.length > 0) {
      sw.workouts.forEach(w => {
        if (!w || typeof w !== 'object') return;
        const type = String(w.type || '').trim();
        const mins = Number(w.minutes);
        const dist = Number(w.distanceKm);
        if (!type) return;
        const validMin = isFinite(mins) && mins > 0 ? Math.round(mins) : 0;
        const validDist = isFinite(dist) && dist > 0 ? Math.round(dist * 100) / 100 : 0;
        if (validMin <= 0 && validDist <= 0) return;
        const item = { type, minutes: validMin };
        if (validDist > 0) item.distanceKm = validDist;
        map[key].workouts.push(item);
      });
    }
  });
  return map;
}

function getHealthSourceEntries() {
  if (Array.isArray(healthDiaryData) && healthDiaryData.length > 0) return healthDiaryData;
  return Array.isArray(diaryData) ? diaryData : [];
}

async function ensureHealthDiaryData(forceReload = false) {
  const hasRecentDiary = !diaryPeriodFilter && !document.getElementById('diary-search')?.value?.trim() && Array.isArray(diaryData) && diaryData.length > 0;
  if (!forceReload && Array.isArray(healthDiaryData) && healthDiaryData.length > 0) {
    return healthDiaryData;
  }
  if (!forceReload && hasRecentDiary) {
    healthDiaryData = diaryData.slice();
    return healthDiaryData;
  }
  if (typeof isAppOffline === 'function' && isAppOffline()) {
    if (typeof getOfflineCacheEntry === 'function') {
      const cache = await getOfflineCacheEntry('diary', { allowStaleOnOffline: true });
      if (cache && Array.isArray(cache.entries)) {
        healthDiaryData = cache.entries.slice();
        return healthDiaryData;
      }
    }
    healthDiaryData = Array.isArray(diaryData) ? diaryData.slice() : [];
    return healthDiaryData;
  }
  try {
    const data = await apiGet({ api: 'diary', months: '2', limit: '0', sort: 'desc' });
    healthDiaryData = Array.isArray(data && data.entries) ? data.entries : [];
  } catch (_) {
    if (!Array.isArray(healthDiaryData) || healthDiaryData.length === 0) {
      healthDiaryData = Array.isArray(diaryData) ? diaryData.slice() : [];
    }
  }
  return healthDiaryData;
}

async function reloadHealthTab(tab) {
  await ensureHealthDiaryData(true);
  if (tab === 'sleep') renderSleepView();
  else if (tab === 'exercise') renderExerciseView();
}

function formatSleepDisplayText(sleep) {
  if (!sleep) return 'データなし';
  const deepPart = sleep.deepMinutes > 0 ? `（深い睡眠${formatDiaryHealthDurationJa(sleep.deepMinutes)}）` : '';
  return `${formatDiaryHealthDurationJa(sleep.minutes)}${deepPart}`;
}

function formatSleepTimeRange(sleep) {
  if (!sleep) return '';
  const start = String(sleep.start || '').trim();
  const end = String(sleep.end || '').trim();
  if (start && end) return `${start} 〜 ${end}`;
  if (start) return `${start} 〜`;
  if (end) return `〜 ${end}`;
  return '';
}

function computeSleepStats(entries, baseDateIso) {
  const byDate = buildHealthByDateMap(entries);
  const days30 = buildRecentDateList(30, baseDateIso);
  const days14 = days30.slice(0, 14);
  const days7 = days30.slice(0, 7);

  const avgWindow = (dayList) => {
    const recs = dayList.map(d => byDate[d.date] && byDate[d.date].sleep).filter(Boolean);
    if (recs.length === 0) return { count: 0, avgMinutes: null, avgDeepMinutes: null };
    const sumMin = recs.reduce((s, r) => s + r.minutes, 0);
    const deepRecs = recs.filter(r => r.deepMinutes > 0);
    const avgDeep = deepRecs.length > 0
      ? Math.round(deepRecs.reduce((s, r) => s + r.deepMinutes, 0) / deepRecs.length)
      : null;
    return {
      count: recs.length,
      avgMinutes: Math.round(sumMin / recs.length),
      avgDeepMinutes: avgDeep,
    };
  };

  const recs30 = days30.map(d => byDate[d.date] && byDate[d.date].sleep).filter(Boolean);
  const avgStart = computeAverageTimeHm(recs30.map(r => r.start).filter(Boolean), 18 * 60);
  const avgEnd = computeAverageTimeHm(recs30.map(r => r.end).filter(Boolean), 18 * 60);

  const rows14 = days14.map(d => ({
    date: d.date,
    weekday: d.weekday,
    sleep: (byDate[d.date] && byDate[d.date].sleep) || null,
  }));

  return {
    avg7: avgWindow(days7),
    avg30: avgWindow(days30),
    avgStart,
    avgEnd,
    rows14,
  };
}

function renderSleepView(baseDateIso) {
  const sumEl = document.getElementById('sleep-summary');
  const listEl = document.getElementById('sleep-list');
  const countEl = document.getElementById('sleep-count');
  if (!sumEl || !listEl) return;

  const entries = getHealthSourceEntries();
  const stats = computeSleepStats(entries, baseDateIso);

  const fmtAvgCard = (label, a) => {
    if (!a || a.count === 0) {
      return `
        <div class="health-stat-box">
          <div class="health-stat-label">${esc(label)}</div>
          <div class="health-stat-val muted">データなし</div>
        </div>`;
    }
    const deepLine = a.avgDeepMinutes !== null
      ? `<div class="health-stat-sub">深い睡眠 ${esc(formatDiaryHealthDurationJa(a.avgDeepMinutes))}（${a.count}日）</div>`
      : `<div class="health-stat-sub">${a.count}日分の平均</div>`;
    return `
      <div class="health-stat-box">
        <div class="health-stat-label">${esc(label)}</div>
        <div class="health-stat-val">${esc(formatDiaryHealthDurationJa(a.avgMinutes))}</div>
        ${deepLine}
      </div>`;
  };

  const avgTimeHtml = (stats.avgStart || stats.avgEnd)
    ? `<div class="health-time-avg-row">
        <span>平均就寝 <strong>${esc(stats.avgStart || '-')}</strong></span>
        <span>平均起床 <strong>${esc(stats.avgEnd || '-')}</strong></span>
      </div>`
    : `<div class="health-time-avg-row muted">平均就寝・起床時刻：記録なし</div>`;

  // 14日分の棒グラフ（左が古い、右が今日）
  const chartDays = stats.rows14.slice().reverse();
  const maxMins = Math.max(480, ...chartDays.map(r => (r.sleep ? r.sleep.minutes : 0)));
  const barsHtml = chartDays.map(r => {
    const mins = r.sleep ? r.sleep.minutes : 0;
    const deep = r.sleep ? r.sleep.deepMinutes : 0;
    const hPct = mins > 0 ? Math.max(6, Math.round((mins / maxMins) * 100)) : 0;
    const deepPct = mins > 0 && deep > 0 ? Math.min(100, Math.round((deep / mins) * 100)) : 0;
    const valLabel = mins > 0 ? `${(mins / 60).toFixed(1)}` : '';
    const dayLabel = r.date.slice(8).replace(/^0/, '');
    const titleTip = r.sleep ? `${r.date}: ${formatSleepDisplayText(r.sleep)}` : `${r.date}: データなし`;
    return `
      <div class="health-bar-col" title="${esc(titleTip)}">
        <div class="health-bar-val">${esc(valLabel)}</div>
        <div class="health-bar-track">
          ${mins > 0
            ? `<div class="health-bar-fill sleep-bar" style="height:${hPct}%;">
                ${deepPct > 0 ? `<div class="health-bar-deep" style="height:${deepPct}%;"></div>` : ''}
              </div>`
            : '<div class="health-bar-empty"></div>'}
        </div>
        <div class="health-bar-day">${esc(dayLabel)}</div>
      </div>`;
  }).join('');

  sumEl.innerHTML = `
    <div class="health-stat-grid">
      ${fmtAvgCard('直近7日平均', stats.avg7)}
      ${fmtAvgCard('直近30日平均', stats.avg30)}
    </div>
    ${avgTimeHtml}
    <div class="health-chart-wrap">
      <div class="health-chart-head">
        <span>直近14日間の睡眠時間（時間）</span>
        <span class="health-chart-legend"><span class="legend-dot sleep-light"></span>合計 <span class="legend-dot sleep-deep"></span>深い睡眠</span>
      </div>
      <div class="health-bar-chart">${barsHtml}</div>
    </div>`;

  const recorded14 = stats.rows14.filter(r => r.sleep).length;
  if (countEl) countEl.textContent = `直近14日間の睡眠記録（記録あり ${recorded14}日 / 14日）`;

  listEl.innerHTML = stats.rows14.map(r => {
    if (!r.sleep) {
      return `
        <div class="card health-day-card is-empty">
          <div class="health-day-head">
            <span class="health-day-date">${esc(r.date)} (${esc(r.weekday)})</span>
            <span class="health-day-nodata">データなし</span>
          </div>
        </div>`;
    }
    const timeRange = formatSleepTimeRange(r.sleep);
    return `
      <div class="card health-day-card">
        <div class="health-day-head">
          <span class="health-day-date">${esc(r.date)} (${esc(r.weekday)})</span>
          ${timeRange ? `<span class="health-day-time">${esc(timeRange)}</span>` : ''}
        </div>
        <div class="health-day-main sleep-main">睡眠：${esc(formatSleepDisplayText(r.sleep))}</div>
      </div>`;
  }).join('');
}

function formatStepsJa(steps) {
  return `${Math.round(Number(steps) || 0).toLocaleString('ja-JP')} 歩`;
}

function formatCompactStepsLabel(steps) {
  const n = Math.round(Number(steps) || 0);
  if (n <= 0) return '';
  if (n >= 10000) return `${(n / 1000).toFixed(0)}k`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

function formatWorkoutItemText(w) {
  const distPart = (w.distanceKm && Number(w.distanceKm) > 0) ? `（${Number(w.distanceKm)}km）` : '';
  return `運動：${w.type} ${formatDiaryHealthDurationJa(w.minutes)}${distPart}`;
}

function computeExerciseStats(entries, baseDateIso) {
  const byDate = buildHealthByDateMap(entries);
  const days30 = buildRecentDateList(30, baseDateIso);
  const days14 = days30.slice(0, 14);
  const days7 = days30.slice(0, 7);

  const avgStepsWindow = (dayList) => {
    const vals = dayList
      .map(d => (byDate[d.date] && byDate[d.date].steps !== null ? byDate[d.date].steps : null))
      .filter(v => v !== null);
    if (vals.length === 0) return { count: 0, avgSteps: null };
    return {
      count: vals.length,
      avgSteps: Math.round(vals.reduce((s, v) => s + v, 0) / vals.length),
    };
  };

  const rows14 = days14.map(d => ({
    date: d.date,
    weekday: d.weekday,
    steps: (byDate[d.date] && byDate[d.date].steps !== null) ? byDate[d.date].steps : null,
    workouts: (byDate[d.date] && Array.isArray(byDate[d.date].workouts)) ? byDate[d.date].workouts : [],
  }));

  return {
    avg7: avgStepsWindow(days7),
    avg30: avgStepsWindow(days30),
    rows14,
  };
}

function renderExerciseView(baseDateIso) {
  const sumEl = document.getElementById('exercise-summary');
  const listEl = document.getElementById('exercise-list');
  const countEl = document.getElementById('exercise-count');
  if (!sumEl || !listEl) return;

  const entries = getHealthSourceEntries();
  const stats = computeExerciseStats(entries, baseDateIso);

  const fmtAvgCard = (label, a) => {
    if (!a || a.count === 0) {
      return `
        <div class="health-stat-box">
          <div class="health-stat-label">${esc(label)}</div>
          <div class="health-stat-val muted">データなし</div>
        </div>`;
    }
    return `
      <div class="health-stat-box">
        <div class="health-stat-label">${esc(label)}</div>
        <div class="health-stat-val">${esc(formatStepsJa(a.avgSteps))}</div>
        <div class="health-stat-sub">${a.count}日分の平均</div>
      </div>`;
  };

  const chartDays = stats.rows14.slice().reverse();
  const maxSteps = Math.max(10000, ...chartDays.map(r => (r.steps !== null ? r.steps : 0)));
  const barsHtml = chartDays.map(r => {
    const st = r.steps !== null ? r.steps : 0;
    const hasSteps = r.steps !== null;
    const hPct = hasSteps && st > 0 ? Math.max(6, Math.round((st / maxSteps) * 100)) : 0;
    const valLabel = hasSteps ? formatCompactStepsLabel(st) : '';
    const dayLabel = r.date.slice(8).replace(/^0/, '');
    const titleTip = hasSteps ? `${r.date}: ${formatStepsJa(st)}` : `${r.date}: データなし`;
    return `
      <div class="health-bar-col" title="${esc(titleTip)}">
        <div class="health-bar-val">${esc(valLabel)}</div>
        <div class="health-bar-track">
          ${hasSteps && st > 0
            ? `<div class="health-bar-fill exercise-bar" style="height:${hPct}%;"></div>`
            : '<div class="health-bar-empty"></div>'}
        </div>
        <div class="health-bar-day">${esc(dayLabel)}</div>
      </div>`;
  }).join('');

  sumEl.innerHTML = `
    <div class="health-stat-grid">
      ${fmtAvgCard('直近7日平均', stats.avg7)}
      ${fmtAvgCard('直近30日平均', stats.avg30)}
    </div>
    <div class="health-chart-wrap">
      <div class="health-chart-head">
        <span>直近14日間の歩数</span>
        <span class="health-chart-legend"><span class="legend-dot exercise-dot"></span>歩数</span>
      </div>
      <div class="health-bar-chart">${barsHtml}</div>
    </div>`;

  const recorded14 = stats.rows14.filter(r => r.steps !== null).length;
  if (countEl) countEl.textContent = `直近14日間の歩数・運動記録（歩数記録 ${recorded14}日 / 14日）`;

  listEl.innerHTML = stats.rows14.map(r => {
    const hasSteps = r.steps !== null;
    const hasWorkouts = r.workouts.length > 0;
    const workoutsHtml = hasWorkouts
      ? `<div class="exercise-workouts-sub">${r.workouts.map(w => `<div>${esc(formatWorkoutItemText(w))}</div>`).join('')}</div>`
      : '';
    if (!hasSteps && !hasWorkouts) {
      return `
        <div class="card health-day-card is-empty">
          <div class="health-day-head">
            <span class="health-day-date">${esc(r.date)} (${esc(r.weekday)})</span>
            <span class="health-day-nodata">データなし</span>
          </div>
        </div>`;
    }
    return `
      <div class="card health-day-card">
        <div class="health-day-head">
          <span class="health-day-date">${esc(r.date)} (${esc(r.weekday)})</span>
          ${hasSteps ? `<span class="exercise-steps-val">${esc(formatStepsJa(r.steps))}</span>` : '<span class="health-day-nodata">データなし</span>'}
        </div>
        ${workoutsHtml}
      </div>`;
  }).join('');
}
