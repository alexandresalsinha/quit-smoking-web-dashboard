/* Quit-smoking dashboard — aggregates the Drive-backed smoke log client-side. */
(() => {
    'use strict';

    const TYPE_LABELS = {
        cigarette: 'Cigarette',
        joint: 'Joint (legacy → CBD)',
        thc_joint: 'THC joint (legacy → weed)',
        cbd_joint: 'CBD joint',
        weed_joint: 'Weed joint',
        polen_joint: 'Pollen joint',
        other: 'Other',
    };

    // Fixed slot order — color follows the category, never its rank.
    const CATS = [
        { key: 'cig', label: 'Cigarettes', cssVar: '--series-1' },
        { key: 'cbd', label: 'CBD', cssVar: '--series-2' },
        { key: 'weed', label: 'Weed', cssVar: '--series-3' },
        { key: 'polen', label: 'Pollen', cssVar: '--series-4' },
        { key: 'other', label: 'Other', cssVar: '--de-emphasis' },
    ];

    // The log's taxonomy changed in late Oct 2026: "joint" became cbd_joint,
    // "thc_joint" became weed_joint/polen_joint. Fold legacy types into the
    // nearest current category.
    function catOf(type) {
        switch (type) {
            case 'cigarette': return 'cig';
            case 'cbd_joint': case 'joint': return 'cbd';
            case 'weed_joint': case 'thc_joint': return 'weed';
            case 'polen_joint': return 'polen';
            default: return 'other';
        }
    }

    const zeroRow = () => Object.fromEntries(CATS.map(c => [c.key, 0]));
    const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
    const DAY_MS = 24 * 60 * 60 * 1000;

    const state = {
        entries: [],      // [{ type, cat: 'cig'|'joint', date: Date }]
        meta: null,
        rangeDays: 'lastmonth', // '1' | 'yesterday' | 'week' | 'lastmonth' | '3months' | 'month' | 'all'
        customRange: null,  // { from: Date, to: Date } — overrides the presets when set
        activeCats: [],     // categories present anywhere in the log — stable across filters
        selectedCats: null, // Set of cat keys to show, or null = all
        charts: {},
    };

    const $ = id => document.getElementById(id);
    const css = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

    const pad = n => String(n).padStart(2, '0');
    const dayKey = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const startOfDay = d => new Date(d.getFullYear(), d.getMonth(), d.getDate());
    const fmtDay = d => d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
    const fmtDayFull = d => d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
    const fmtDayYear = d => d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

    function fmtDuration(ms) {
        const mins = Math.max(0, Math.floor(ms / 60000));
        const d = Math.floor(mins / 1440);
        const h = Math.floor((mins % 1440) / 60);
        const m = mins % 60;
        if (d > 0) return `${d}d ${h}h`;
        if (h > 0) return `${h}h ${m}m`;
        return `${m} min`;
    }

    // ---------- data ----------

    async function loadData(force = false) {
        const main = $('dashboard');
        const btn = $('refreshBtn');
        btn.disabled = true;
        if (!main.hidden) main.style.opacity = '0.55'; // hold the previous render, no skeleton

        try {
            const res = await fetch(`/api/dashboard${force ? '?refresh=1' : ''}`);
            const body = await res.json();
            if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);

            state.meta = body;
            state.entries = body.entries.map(e => ({
                type: e.type,
                cat: catOf(e.type),
                date: new Date(e.createdAt),
            }));
            state.activeCats = CATS.filter(c => state.entries.some(e => e.cat === c.key));
            // Drop selections for categories no longer in the log.
            if (state.selectedCats) {
                const present = new Set(state.activeCats.map(c => c.key));
                state.selectedCats = new Set([...state.selectedCats].filter(k => present.has(k)));
                if (!state.selectedCats.size || state.selectedCats.size === present.size) state.selectedCats = null;
            }
            renderCatChips();

            // Constrain the custom date pickers to the log's span.
            const todayStr = dayKey(new Date());
            ['fromDate', 'toDate'].forEach(id => {
                const el = $(id);
                if (state.entries.length) el.min = dayKey(state.entries[0].date);
                el.max = todayStr;
            });

            $('errorBanner').hidden = true;
            $('staleBanner').hidden = !body.stale;
            main.hidden = false;
            renderAll();
        } catch (err) {
            const banner = $('errorBanner');
            banner.textContent = err.message;
            banner.hidden = false;
        } finally {
            btn.disabled = false;
            main.style.opacity = '';
        }
    }

    function rangeBounds() {
        const today = startOfDay(new Date());
        const first = state.entries.length ? startOfDay(state.entries[0].date) : today;
        if (state.customRange) {
            let { from, to } = state.customRange;
            if (from > to) [from, to] = [to, from];
            if (to > today) to = today;
            return { from, to };
        }
        if (state.rangeDays === 'all') return { from: first, to: today };
        if (state.rangeDays === 'yesterday') {
            const y = new Date(today.getTime() - DAY_MS);
            return { from: y, to: y };
        }
        if (state.rangeDays === 'month') {
            return { from: new Date(today.getFullYear(), today.getMonth(), 1), to: today };
        }
        if (state.rangeDays === 'week') {
            // Previous calendar week, Monday through Sunday.
            const daysSinceMonday = (today.getDay() + 6) % 7;
            const y = today.getFullYear(), m = today.getMonth(), d = today.getDate();
            return {
                from: new Date(y, m, d - daysSinceMonday - 7),
                to: new Date(y, m, d - daysSinceMonday - 1),
            };
        }
        if (state.rangeDays === 'lastmonth') {
            // Previous calendar month.
            return {
                from: new Date(today.getFullYear(), today.getMonth() - 1, 1),
                to: new Date(today.getFullYear(), today.getMonth(), 0),
            };
        }
        if (state.rangeDays === '3months') {
            // The three previous calendar months.
            return {
                from: new Date(today.getFullYear(), today.getMonth() - 3, 1),
                to: new Date(today.getFullYear(), today.getMonth(), 0),
            };
        }
        const n = Number(state.rangeDays);
        return { from: new Date(today.getTime() - (n - 1) * DAY_MS), to: today };
    }

    const catVisible = e => !state.selectedCats || state.selectedCats.has(e.cat);
    const visibleCats = () => state.selectedCats
        ? state.activeCats.filter(c => state.selectedCats.has(c.key))
        : state.activeCats;

    function entriesBetween(from, to) {
        const end = to.getTime() + DAY_MS;
        return state.entries.filter(e => catVisible(e) && e.date >= from && e.date.getTime() < end);
    }

    // Continuous per-day series from `from` to `to`, zero-filled.
    function dailySeries(from, to, entries) {
        const byDay = new Map();
        for (const e of entries) {
            const k = dayKey(e.date);
            const row = byDay.get(k) || zeroRow();
            row[e.cat]++;
            byDay.set(k, row);
        }
        const days = [];
        for (let t = from.getTime(); t <= to.getTime(); t += DAY_MS) {
            const d = new Date(t);
            const row = byDay.get(dayKey(d)) || zeroRow();
            const total = CATS.reduce((sum, c) => sum + row[c.key], 0);
            days.push({ date: d, ...row, total });
        }
        return days;
    }

    function movingAverage(values, window) {
        return values.map((_, i) => {
            const slice = values.slice(Math.max(0, i - window + 1), i + 1);
            return slice.reduce((a, b) => a + b, 0) / slice.length;
        });
    }

    function longestZeroStreak(days) {
        let best = { len: 0, start: null, end: null };
        let cur = null;
        for (const d of days) {
            if (d.total === 0) {
                cur = cur || { len: 0, start: d.date };
                cur.len++;
                cur.end = d.date;
                if (cur.len > best.len) best = { ...cur };
            } else {
                cur = null;
            }
        }
        return best;
    }

    // ---------- render ----------

    function renderAll() {
        renderMeta();
        const { from, to } = rangeBounds();
        const scoped = entriesBetween(from, to);
        const days = dailySeries(from, to, scoped);

        renderRangeLabel(from, to, days.length);
        renderHero();
        renderKpis(from, to, scoped, days);
        renderInsights(scoped, days);
        renderCharts(days, scoped);
        renderTable(days);
    }

    function renderRangeLabel(from, to, nDays) {
        const sameDay = from.getTime() === to.getTime();
        const text = sameDay
            ? `Showing ${fmtDayFull(from)}`
            : `Showing ${fmtDayYear(from)} – ${fmtDayYear(to)} (${nDays} days)`;
        $('rangeLabel').textContent = text;
    }

    function renderMeta() {
        const m = state.meta;
        const parts = [`${m.entryCount} entries`];
        if (m.exportedAt) parts.push(`exported ${new Date(m.exportedAt).toLocaleString()}`);
        parts.push(`fetched ${new Date(m.fetchedAt).toLocaleTimeString()}`);
        $('dataMeta').textContent = parts.join(' · ');
    }

    function renderHero() {
        const visible = state.entries.filter(catVisible);
        const last = visible[visible.length - 1];
        if (!last) {
            $('heroValue').textContent = '—';
            $('heroSub').textContent = state.selectedCats ? 'No entries for the selected categories.' : 'No entries logged yet.';
            return;
        }
        $('heroValue').textContent = fmtDuration(Date.now() - last.date.getTime());
        $('heroSub').textContent =
            `Last entry: ${TYPE_LABELS[last.type] || last.type} on ${fmtDayFull(last.date)} at ${pad(last.date.getHours())}:${pad(last.date.getMinutes())}`;
    }

    function tile({ label, value, delta, sub }) {
        const el = document.createElement('div');
        el.className = 'tile';
        const l = document.createElement('p'); l.className = 'tile-label'; l.textContent = label;
        const v = document.createElement('p'); v.className = 'tile-value'; v.textContent = value;
        el.append(l, v);
        if (delta) {
            const d = document.createElement('p');
            d.className = `tile-delta ${delta.cls}`;
            d.textContent = delta.text;
            el.append(d);
        }
        if (sub) {
            const s = document.createElement('p'); s.className = 'tile-sub'; s.textContent = sub;
            el.append(s);
        }
        return el;
    }

    // Down is good on a quit-smoking dashboard.
    function deltaVsPrev(current, previous, label) {
        if (previous == null) return null;
        if (previous === 0 && current === 0) return { cls: 'flat', text: `— same as ${label}` };
        if (previous === 0) return { cls: 'bad', text: `▲ up from 0 ${label}` };
        const pct = Math.round(((current - previous) / previous) * 100);
        if (pct === 0) return { cls: 'flat', text: `— same as ${label}` };
        return pct < 0
            ? { cls: 'good', text: `▼ ${Math.abs(pct)}% vs ${label}` }
            : { cls: 'bad', text: `▲ ${pct}% vs ${label}` };
    }

    function renderKpis(from, to, scoped, days) {
        const row = $('kpiRow');
        row.textContent = '';

        const total = scoped.length;
        const byCat = zeroRow();
        scoped.forEach(e => byCat[e.cat]++);
        const nDays = days.length;
        const avg = nDays ? total / nDays : 0;

        // Previous window of the same length (not meaningful for "all time").
        let prevTotal = null;
        if (state.customRange || state.rangeDays !== 'all') {
            const prevFrom = new Date(from.getTime() - nDays * DAY_MS);
            const prevTo = new Date(from.getTime() - DAY_MS);
            prevTotal = entriesBetween(prevFrom, prevTo).length;
        }
        const prevLabel = nDays === 1
            ? (from.getTime() === startOfDay(new Date()).getTime() ? 'yesterday' : 'the day before')
            : `prev ${nDays} days`;

        const smokeFree = days.filter(d => d.total === 0).length;
        const streak = longestZeroStreak(days);

        row.append(
            tile({
                label: 'Total smoked', value: String(total),
                delta: deltaVsPrev(total, prevTotal, prevLabel),
                sub: `${avg.toFixed(1)} per day`,
            }),
            ...visibleCats().map(c => tile({
                label: c.key === 'cig' || c.key === 'other' ? c.label : `${c.label} joints`,
                value: String(byCat[c.key]),
                sub: total ? `${Math.round(byCat[c.key] / total * 100)}% of total` : undefined,
            })),
            tile({ label: 'Smoke-free days', value: String(smokeFree), sub: `of ${nDays} days` }),
            tile({
                label: 'Longest smoke-free run', value: `${streak.len}d`,
                sub: streak.len ? `${fmtDay(streak.start)} – ${fmtDay(streak.end)}` : undefined,
            }),
        );
    }

    function renderInsights(scoped, days) {
        const list = $('insightsList');
        list.textContent = '';
        const add = (parts) => {
            const li = document.createElement('li');
            for (const p of parts) {
                if (p.strong) {
                    const s = document.createElement('strong');
                    s.textContent = p.strong;
                    li.append(s);
                } else {
                    li.append(document.createTextNode(p.text));
                }
            }
            list.append(li);
        };

        if (!scoped.length) {
            add([{ text: 'No entries in this period — every day was smoke-free.' }]);
            return;
        }

        // 7 vs previous 7 days, always on the full log.
        const today = startOfDay(new Date());
        const last7 = entriesBetween(new Date(today.getTime() - 6 * DAY_MS), today).length;
        const prev7 = entriesBetween(new Date(today.getTime() - 13 * DAY_MS), new Date(today.getTime() - 7 * DAY_MS)).length;
        if (prev7 > 0 || last7 > 0) {
            const dir = last7 < prev7 ? 'down' : last7 > prev7 ? 'up' : 'level';
            const pct = prev7 ? Math.round(Math.abs(last7 - prev7) / prev7 * 100) : null;
            add([
                { text: 'Last 7 days: ' }, { strong: `${last7} smoked` },
                { text: `, ${dir}${pct != null && dir !== 'level' ? ` ${pct}%` : ''} from ${prev7} the week before.` },
            ]);
        }

        // Current smoke-free run (trailing zeros in the day series).
        let trailing = 0;
        for (let i = days.length - 1; i >= 0 && days[i].total === 0; i--) trailing++;
        if (trailing > 0) {
            add([{ text: 'Current run: ' }, { strong: `${trailing} smoke-free day${trailing > 1 ? 's' : ''}` }, { text: ' and counting.' }]);
        }

        // Peak hour.
        const byHour = new Array(24).fill(0);
        scoped.forEach(e => byHour[e.date.getHours()]++);
        const peakHour = byHour.indexOf(Math.max(...byHour));
        add([
            { text: 'Cravings peak around ' }, { strong: `${pad(peakHour)}:00–${pad((peakHour + 1) % 24)}:00` },
            { text: ` (${byHour[peakHour]} entries).` },
        ]);

        // Busiest weekday.
        const byDow = new Array(7).fill(0);
        days.forEach(d => { byDow[(d.date.getDay() + 6) % 7] += d.total; });
        const peakDow = byDow.indexOf(Math.max(...byDow));
        add([{ strong: WEEKDAYS[peakDow] }, { text: ` is the heaviest day (${byDow[peakDow]} smoked in this period).` }]);

        // Mix.
        const byCat = zeroRow();
        scoped.forEach(e => byCat[e.cat]++);
        const shares = visibleCats()
            .map(c => ({ label: c.label.toLowerCase(), n: byCat[c.key] }))
            .filter(s => s.n > 0)
            .sort((a, b) => b.n - a.n)
            .map(s => `${Math.round(s.n / scoped.length * 100)}% ${s.label}`);
        if (shares.length) {
            add([{ text: 'The mix is ' }, { strong: shares[0] }, { text: shares.length > 1 ? `, then ${shares.slice(1).join(', ')}.` : '.' }]);
        }

        // Late-night share.
        const night = scoped.filter(e => e.date.getHours() < 6).length;
        if (night / scoped.length >= 0.1) {
            add([
                { strong: `${Math.round(night / scoped.length * 100)}%` },
                { text: ' happen between midnight and 06:00 — late nights are a trigger.' },
            ]);
        }
    }

    // ---------- charts ----------

    function chartTheme() {
        return {
            surface: css('--surface-1'),
            grid: css('--grid'),
            baseline: css('--baseline'),
            muted: css('--text-muted'),
            secondary: css('--text-secondary'),
            primary: css('--text-primary'),
            s1: css('--series-1'),
            deEmph: css('--de-emphasis'),
            cat: Object.fromEntries(CATS.map(c => [c.key, css(c.cssVar)])),
        };
    }

    function baseOptions(t, { legend = false, stacked = false } = {}) {
        return {
            responsive: true,
            maintainAspectRatio: false,
            animation: false,
            interaction: { mode: 'index', intersect: false },
            plugins: {
                legend: {
                    display: legend,
                    position: 'top',
                    align: 'end',
                    labels: { color: t.secondary, boxWidth: 14, boxHeight: 14, padding: 14, font: { size: 12 } },
                },
                tooltip: {
                    backgroundColor: t.surface,
                    titleColor: t.primary,
                    bodyColor: t.primary,
                    borderColor: t.baseline,
                    borderWidth: 1,
                    padding: 10,
                    boxPadding: 4,
                    usePointStyle: false,
                },
            },
            scales: {
                x: {
                    stacked,
                    grid: { display: false },
                    border: { color: t.baseline },
                    ticks: { color: t.muted, maxRotation: 0, autoSkip: true, font: { size: 11 } },
                },
                y: {
                    stacked,
                    beginAtZero: true,
                    grid: { color: t.grid, drawTicks: false },
                    border: { display: false },
                    ticks: { color: t.muted, precision: 0, font: { size: 11 } },
                },
            },
        };
    }

    function makeChart(id, config) {
        if (state.charts[id]) state.charts[id].destroy();
        state.charts[id] = new Chart($(id).getContext('2d'), config);
    }

    function renderCharts(days, scoped) {
        const t = chartTheme();
        Chart.defaults.font.family = 'system-ui, -apple-system, "Segoe UI", sans-serif';

        // --- Daily stacked bars (one segment per category) + 7-day average line ---
        const labels = days.map(d => fmtDay(d.date));
        const avg7 = movingAverage(days.map(d => d.total), 7);
        const cats = visibleCats();
        makeChart('dailyChart', {
            data: {
                labels,
                datasets: [
                    ...cats.map((c, i) => ({
                        type: 'bar', label: c.label, data: days.map(d => d[c.key]),
                        backgroundColor: t.cat[c.key], stack: 'day', maxBarThickness: 24,
                        // 2px surface gap below each upper segment; rounded data-end on the top one.
                        ...(i < cats.length - 1
                            ? { borderColor: t.surface, borderWidth: { top: 2 } }
                            : { borderRadius: { topLeft: 4, topRight: 4 } }),
                    })),
                    {
                        type: 'line', label: '7-day average', data: avg7,
                        borderColor: t.deEmph, borderWidth: 2, pointRadius: 0,
                        borderJoinStyle: 'round', borderCapStyle: 'round', tension: 0.3,
                    },
                ],
            },
            options: baseOptions(t, { legend: true, stacked: true }),
        });

        // --- Weekly totals (Monday-start buckets) ---
        const weeks = new Map();
        for (const d of days) {
            const monday = new Date(d.date.getTime() - ((d.date.getDay() + 6) % 7) * DAY_MS);
            const k = dayKey(monday);
            const w = weeks.get(k) || { date: monday, ...zeroRow() };
            cats.forEach(c => { w[c.key] += d[c.key]; });
            weeks.set(k, w);
        }
        const weekRows = [...weeks.values()].sort((a, b) => a.date - b.date);
        const pointStyle = {
            pointRadius: 4, pointHoverRadius: 6,
            pointBorderColor: t.surface, pointBorderWidth: 2,
            borderWidth: 2, borderJoinStyle: 'round', borderCapStyle: 'round', tension: 0.25,
        };
        makeChart('weeklyChart', {
            type: 'line',
            data: {
                labels: weekRows.map(w => `wk of ${fmtDay(w.date)}`),
                datasets: cats.map(c => ({
                    label: c.label, data: weekRows.map(w => w[c.key]),
                    borderColor: t.cat[c.key], pointBackgroundColor: t.cat[c.key], ...pointStyle,
                })),
            },
            options: baseOptions(t, { legend: true }),
        });

        // --- Hour of day (single series → single hue, no legend) ---
        const byHour = new Array(24).fill(0);
        scoped.forEach(e => byHour[e.date.getHours()]++);
        makeChart('hourChart', {
            type: 'bar',
            data: {
                labels: byHour.map((_, h) => `${pad(h)}h`),
                datasets: [{
                    label: 'Entries', data: byHour, backgroundColor: t.s1,
                    maxBarThickness: 24, borderRadius: { topLeft: 4, topRight: 4 },
                }],
            },
            options: baseOptions(t),
        });

        // --- Day of week ---
        const byDow = new Array(7).fill(0);
        days.forEach(d => { byDow[(d.date.getDay() + 6) % 7] += d.total; });
        makeChart('weekdayChart', {
            type: 'bar',
            data: {
                labels: WEEKDAYS.map(w => w.slice(0, 3)),
                datasets: [{
                    label: 'Smoked', data: byDow, backgroundColor: t.s1,
                    maxBarThickness: 24, borderRadius: { topLeft: 4, topRight: 4 },
                }],
            },
            options: baseOptions(t),
        });

        // --- Type breakdown (horizontal, single hue, value at the bar tip) ---
        const byType = new Map();
        scoped.forEach(e => byType.set(e.type, (byType.get(e.type) || 0) + 1));
        const typeRows = [...byType.entries()].sort((a, b) => b[1] - a[1]);
        const typeOpts = baseOptions(t);
        typeOpts.indexAxis = 'y';
        typeOpts.interaction = { mode: 'nearest', intersect: false };
        typeOpts.scales = {
            x: {
                beginAtZero: true,
                grid: { color: t.grid, drawTicks: false },
                border: { display: false },
                ticks: { color: t.muted, precision: 0, font: { size: 11 } },
            },
            y: {
                grid: { display: false },
                border: { color: t.baseline },
                ticks: { color: t.secondary, font: { size: 12 } },
            },
        };
        typeOpts.layout = { padding: { right: 36 } };
        makeChart('typeChart', {
            type: 'bar',
            data: {
                labels: typeRows.map(([type]) => TYPE_LABELS[type] || type),
                datasets: [{
                    label: 'Count', data: typeRows.map(([, n]) => n), backgroundColor: t.s1,
                    maxBarThickness: 20, borderRadius: 4, borderSkipped: 'start',
                }],
            },
            options: typeOpts,
            plugins: [{
                id: 'barTipValues',
                afterDatasetsDraw(chart) {
                    const { ctx } = chart;
                    const meta = chart.getDatasetMeta(0);
                    ctx.save();
                    ctx.fillStyle = t.secondary;
                    ctx.font = '12px system-ui, -apple-system, "Segoe UI", sans-serif';
                    ctx.textBaseline = 'middle';
                    meta.data.forEach((bar, i) => {
                        ctx.fillText(String(chart.data.datasets[0].data[i]), bar.x + 8, bar.y);
                    });
                    ctx.restore();
                },
            }],
        });
    }

    function renderTable(days) {
        const table = $('dailyTable');
        const headRow = table.querySelector('thead tr');
        headRow.textContent = '';
        const cats = visibleCats();
        const headers = ['Date', ...cats.map(c => c.key === 'cig' || c.key === 'other' ? c.label : `${c.label} joints`), 'Total'];
        headers.forEach((h, i) => {
            const th = document.createElement('th');
            if (i > 0) th.className = 'num';
            th.textContent = h;
            headRow.append(th);
        });

        const tbody = table.querySelector('tbody');
        tbody.textContent = '';
        [...days].reverse().forEach(d => {
            const tr = document.createElement('tr');
            if (d.total === 0) tr.className = 'smoke-free';
            const cells = [fmtDayFull(d.date), ...cats.map(c => d[c.key]), d.total];
            cells.forEach((c, i) => {
                const td = document.createElement('td');
                if (i > 0) td.className = 'num';
                td.textContent = String(c);
                tr.append(td);
            });
            tbody.append(tr);
        });
    }

    // ---------- wiring ----------

    function renderCatChips() {
        const row = $('catRow');
        row.textContent = '';
        row.hidden = state.activeCats.length < 2;
        const mk = (label, key, dotColor) => {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'chip';
            b.dataset.cat = key || 'all';
            if (dotColor) {
                const dot = document.createElement('span');
                dot.className = 'chip-dot';
                dot.style.background = dotColor;
                b.append(dot);
            }
            b.append(document.createTextNode(label));
            const selected = key ? !!(state.selectedCats && state.selectedCats.has(key)) : !state.selectedCats;
            b.classList.toggle('selected', selected);
            row.append(b);
        };
        mk('All', null);
        state.activeCats.forEach(c => mk(c.label, c.key, css(c.cssVar)));
    }

    $('catRow').addEventListener('click', e => {
        const chip = e.target.closest('.chip');
        if (!chip) return;
        const key = chip.dataset.cat;
        if (key === 'all') {
            state.selectedCats = null;
        } else {
            const sel = new Set(state.selectedCats || []);
            sel.has(key) ? sel.delete(key) : sel.add(key);
            // Nothing selected, or everything selected → same as "All".
            state.selectedCats = sel.size && sel.size < state.activeCats.length ? sel : null;
        }
        renderCatChips();
        if (state.meta) renderAll();
    });

    function selectRange(days) {
        state.rangeDays = days;
        state.customRange = null;
        $('fromDate').value = '';
        $('toDate').value = '';
        $('clearRange').hidden = true;
        document.querySelectorAll('#filterRow .chip').forEach(c =>
            c.classList.toggle('selected', c.dataset.days === days));
        if (state.meta) renderAll();
    }

    const parseInputDate = v => {
        const [y, m, d] = v.split('-').map(Number);
        return new Date(y, m - 1, d);
    };

    function onCustomRangeChange() {
        const f = $('fromDate').value;
        const t = $('toDate').value;
        if (!f && !t) { selectRange(state.rangeDays); return; }
        const today = startOfDay(new Date());
        const first = state.entries.length ? startOfDay(state.entries[0].date) : today;
        state.customRange = {
            from: f ? parseInputDate(f) : first,
            to: t ? parseInputDate(t) : today,
        };
        document.querySelectorAll('#filterRow .chip').forEach(c => c.classList.remove('selected'));
        $('clearRange').hidden = false;
        if (state.meta) renderAll();
    }

    $('fromDate').addEventListener('change', onCustomRangeChange);
    $('toDate').addEventListener('change', onCustomRangeChange);

    $('filterRow').addEventListener('click', e => {
        const chip = e.target.closest('.chip');
        if (!chip) return;
        if (chip.id === 'clearRange') selectRange(state.rangeDays);
        else if (chip.dataset.days) selectRange(chip.dataset.days);
    });

    $('refreshBtn').addEventListener('click', () => loadData(true));

    // Dark mode is selected, not flipped — rebuild charts with the mode's own steps.
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
        if (state.meta) renderAll();
    });

    selectRange('lastmonth');
    loadData();
})();
