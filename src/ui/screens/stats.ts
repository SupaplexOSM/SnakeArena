import { findAi } from '../../ai/registry';
import { EXTRA_TYPES, TOURNAMENT_CONFIG, type DeathCause } from '../../engine';
import { ranking, summarize, type AggregateFile, type AiStats } from '../../stats/aggregate';
import {
  exportLocalStats,
  importLocalStats,
  loadGlobalData,
  loadLocalStats,
  resetLocalStats,
  type GlobalData,
} from '../../stats/localStore';
import type { GameRecord } from '../../stats/types';
import { barList, columnChart, divergingBarList, lineChart, statTile } from '../charts';
import { formatTime, h } from '../dom';
import type { Nav, Screen } from '../nav';
import { load, save } from '../storage';
import { arenaScreen } from './arena';
import { menuScreen } from './menu';

type Source = 'global' | 'local';

const CAUSES: Record<DeathCause | 'survived', string> = {
  survived: 'Überlebt',
  wall: 'Wand',
  trail: 'Fremde Spur',
  self: 'Eigene Spur',
  headon: 'Frontal',
  heavy: 'Heavy Shot',
  suddendeath: 'Sudden Death',
  left: 'Verlassen',
};
const EXTRA_NAMES: Record<string, string> = { triple: 'Triple', shield: 'Schild', heavy: 'Heavy' };

/** Anzeigename: aus der KI-Datei, sonst der gespeicherte Name. */
const aiName = (id: string, fallback: string) => findAi(id)?.name ?? fallback;

const pct = (v: number, digits = 0) =>
  `${v.toLocaleString('de-DE', { minimumFractionDigits: digits, maximumFractionDigits: digits })} %`;
const fmt = (v: number, digits = 1) => v.toLocaleString('de-DE', { maximumFractionDigits: digits, minimumFractionDigits: digits });

export interface StatsOptions {
  source?: Source;
  ai?: string;
}

/** Statistik: Rangliste der KIs (global aus den Turnieren oder lokal) und Details pro KI. */
export function statsScreen(opts: StatsOptions = {}): Screen {
  return (root: HTMLElement, nav: Nav) => {
    const prefs = load<{ source: Source }>('snakearena.statsView.v1', { source: 'global' });
    let source: Source = opts.source ?? prefs.source;
    let selected: string | null = opts.ai ?? null;
    let global: GlobalData | null | undefined;

    const body = h('div', { class: 'stats-body' });
    const sourceSeg = h('div', { class: 'segmented' });
    const renderSourceSeg = () =>
      sourceSeg.replaceChildren(
        ...(
          [
            ['global', 'Global (Turniere)'],
            ['local', 'Lokal (Browser)'],
          ] as const
        ).map(([v, label]) =>
          h(
            'button',
            {
              class: `seg${source === v ? ' selected' : ''}`,
              onclick: () => {
                source = v;
                save('snakearena.statsView.v1', { source });
                renderSourceSeg();
                void render();
              },
            },
            label,
          ),
        ),
      );
    renderSourceSeg();

    root.append(
      h(
        'div',
        { class: 'screen stats-screen' },
        h(
          'header',
          { class: 'hud' },
          h('div', { class: 'hud-stats' }, h('span', { class: 'hud-title' }, 'Statistik'), sourceSeg),
          h(
            'div',
            { class: 'hud-stats' },
            h('button', { class: 'seg-btn', onclick: () => nav.go(arenaScreen()) }, 'KI-Arena'),
            h('button', { class: 'seg-btn', onclick: () => nav.go(menuScreen) }, 'Menü'),
          ),
        ),
        body,
      ),
    );

    async function render() {
      let agg: AggregateFile | null;
      let recent: GameRecord[];
      let replayIds = new Set<string>();
      let footer: HTMLElement;
      if (source === 'global') {
        if (global === undefined) {
          body.replaceChildren(h('p', { class: 'stats-empty blink-slow' }, 'Lade Turnierdaten …'));
          global = await loadGlobalData();
        }
        agg = global?.aggregate ?? null;
        recent = global?.recent ?? [];
        replayIds = new Set(global?.replays.map((r) => r.id));
        const lastRun = global?.runs[0];
        footer = h(
          'p',
          { class: 'stats-note' },
          agg
            ? `${agg.totalGames.toLocaleString('de-DE')} Turnierspiele · Stand ${new Date(agg.updated).toLocaleString('de-DE')}` +
                (lastRun ? ` · letzter Lauf: ${lastRun.games} Spiele` : '')
            : '',
        );
      } else {
        const local = loadLocalStats();
        agg = local.aggregate;
        recent = local.recent;
        footer = localTools();
      }

      if (!agg || agg.totalGames === 0) {
        body.replaceChildren(
          h(
            'div',
            { class: 'stats-empty' },
            source === 'global'
              ? 'Noch keine Turnierdaten. Sie entstehen, sobald die GitHub Action „KI-Turnier“ gelaufen ist.'
              : 'Noch keine lokalen Spiele. Starte die KI-Arena im Modus „Lokal“.',
          ),
          footer,
        );
        return;
      }

      const list = ranking(agg);
      if (!selected || !agg.ais[selected]) selected = list[0]?.id ?? null;
      body.replaceChildren(
        h(
          'div',
          { class: 'stats-grid' },
          h('section', { class: 'panel stats-ranking' }, h('h2', { class: 'panel-title' }, 'Rangliste'), rankingTable(list), footer),
          h('section', { class: 'panel stats-detail' }, selected ? detail(agg, agg.ais[selected]!, recent, replayIds) : ''),
        ),
      );
    }

    function rankingTable(list: AiStats[]): HTMLElement {
      return h(
        'table',
        { class: 'results ranking' },
        h(
          'thead',
          {},
          h('tr', {}, h('th', {}, '#'), h('th', {}, 'KI'), h('th', {}, 'Ø Sieg'), h('th', {}, 'Spiele'), h('th', {}, 'Siege'), h('th', {}, 'Überlebt')),
        ),
        h(
          'tbody',
          {},
          ...list.map((s, i) => {
            const m = summarize(s);
            return h(
              'tr',
              {
                class: `clickable${s.id === selected ? ' own' : ''}`,
                tabIndex: 0,
                onclick: () => {
                  selected = s.id;
                  void render();
                },
                onkeydown: (e: KeyboardEvent) => {
                  if (e.key === 'Enter') {
                    selected = s.id;
                    void render();
                  }
                },
              },
              h('td', {}, i + 1),
              h('td', {}, aiName(s.id, s.name)),
              h(
                'td',
                { class: 'bar-cell' },
                h('span', { class: 'bar-track small' }, h('i', { class: 'bar-fill', style: { width: `${m.avgWinPercent}%` } })),
                pct(m.avgWinPercent, 1),
              ),
              h('td', {}, s.games.toLocaleString('de-DE')),
              h('td', {}, pct(m.winRate * 100)),
              h('td', {}, pct(m.avgSurvivedFraction * 100)),
            );
          }),
        ),
      );
    }

    function detail(agg: AggregateFile, s: AiStats, recent: GameRecord[], replayIds: Set<string>): HTMLElement {
      const m = summarize(s);
      const def = findAi(s.id);
      const tickMs = TOURNAMENT_CONFIG.tickMs ?? 85;
      const versions = Object.keys(s.versions).length;

      const tiles = h(
        'div',
        { class: 'stat-tiles' },
        statTile('Ø Sieg', pct(m.avgWinPercent, 1)),
        statTile('Spiele', s.games.toLocaleString('de-DE')),
        statTile('Siege', s.wins.toLocaleString('de-DE'), pct(m.winRate * 100, 1)),
        statTile(
          'Ø Überleben',
          `${Math.round(m.avgSurvivedTicks)} Ticks`,
          `≈ ${formatTime(m.avgSurvivedTicks * tickMs)} min`,
        ),
      );

      const survivalNote = h(
        'p',
        { class: 'stats-note big' },
        `${aiName(s.id, s.name)} hat im Mittel ${pct(m.avgSurvivedFraction * 100)} der Spielzeit überlebt.`,
      );

      const histogram = columnChart(
        s.histogram.map((n, i) => ({
          label: `${i * 10}`,
          value: n,
          tip: `${i * 10} % Sieg: ${n} Spiele (${pct((n / Math.max(1, s.games)) * 100)})`,
        })),
        { title: 'Häufigkeit der Sieg-Prozentwerte' },
      );

      // Platzierungen nach Spielerzahl
      const counts = Object.keys(s.placements)
        .map(Number)
        .sort((a, b) => a - b);
      const maxN = Math.max(...counts, 2);
      const placements = h(
        'figure',
        { class: 'chart-wrap' },
        h('figcaption', {}, 'Platzierungen nach Spielerzahl'),
        h(
          'table',
          { class: 'results compact' },
          h('thead', {}, h('tr', {}, h('th', {}, 'Spieler'), ...Array.from({ length: maxN }, (_, i) => h('th', {}, `${i + 1}.`)))),
          h(
            'tbody',
            {},
            ...counts.map((n) => {
              const row = s.placements[String(n)]!;
              const total = row.reduce((a, b) => a + b, 0);
              return h(
                'tr',
                {},
                h('td', {}, `${n}er (${total})`),
                ...Array.from({ length: maxN }, (_, i) =>
                  h('td', { title: i < n ? `${row[i] ?? 0} von ${total}` : '' }, i < n ? pct(((row[i] ?? 0) / Math.max(1, total)) * 100) : ''),
                ),
              );
            }),
          ),
        ),
      );

      const causes = barList(
        [['survived', s.survived] as const, ...Object.entries(s.deathCauses)]
          .map(([k, v]) => ({
            label: CAUSES[k as keyof typeof CAUSES] ?? k,
            value: v,
            display: pct((v / Math.max(1, s.games)) * 100),
            tip: `${v} von ${s.games} Spielen`,
          }))
          .filter((d) => d.value > 0)
          .sort((a, b) => b.value - a.value),
        'Spielende durch',
      );

      // Pro-Spiel-Kennzahlen im Vergleich zum Durchschnitt aller KIs (jede KI zählt gleich)
      const metrics: { label: string; get: (a: AiStats) => number; digits: number }[] = [
        { label: 'Schüsse', get: (a) => a.shots / a.games, digits: 1 },
        { label: 'Zerstörte Segmente', get: (a) => a.segmentsDestroyed / a.games, digits: 1 },
        { label: 'Kills', get: (a) => a.kills / a.games, digits: 2 },
        { label: 'Heavy-Shot-Kills', get: (a) => (a.heavyKills ?? 0) / a.games, digits: 3 },
        { label: 'Nitro-Einsätze', get: (a) => (a.nitroUses ?? 0) / a.games, digits: 2 },
        { label: 'Nitro-Zeit', get: (a) => (a.nitroTicks ?? 0) / a.games, digits: 1 },
        ...EXTRA_TYPES.map((t) => ({
          label: `Extra ${EXTRA_NAMES[t] ?? t}`,
          get: (a: AiStats) => (a.extras[t] ?? 0) / a.games,
          digits: 2,
        })),
      ];
      const pool = Object.values(agg.ais).filter((a) => a.games > 0);
      const perGame = divergingBarList(
        metrics.map((mt) => {
          const value = mt.get(s);
          const mean = pool.reduce((sum, a) => sum + mt.get(a), 0) / Math.max(1, pool.length);
          return { label: mt.label, value, mean, display: fmt(value, mt.digits), meanDisplay: fmt(mean, mt.digits) };
        }),
        'Pro Spiel im Vergleich',
        'Mitte = Durchschnitt aller KIs. Grün nach rechts: mehr, rot nach links: weniger (doppelt so viel bzw. nichts = ganzer Balken).',
      );

      const secs = (ticks: number) => `${fmt((ticks * tickMs) / 1000, 1)} s`;
      const nitro = h(
        'figure',
        { class: 'chart-wrap' },
        h('figcaption', {}, 'Nitro'),
        h(
          'div',
          { class: 'stat-tiles' },
          statTile('Gesamt', secs(s.nitroTicks ?? 0), `${(s.nitroUses ?? 0).toLocaleString('de-DE')} Einsätze`),
          statTile('Pro Spiel', secs(m.nitroTicksPerGame), `${fmt(m.nitroUsesPerGame, 2)} Einsätze`),
          statTile('Ø pro Einsatz', secs(m.nitroTicksPerUse), `${fmt(m.nitroTicksPerUse, 1)} Ticks`),
          statTile('Genutzt', pct(m.nitroShare * 100, 1), 'vom verfügbaren Nitro'),
        ),
      );

      const versus = Object.entries(s.versus).sort((a, b) => b[1].games - a[1].games);
      const versusTable = versus.length
        ? h(
            'figure',
            { class: 'chart-wrap' },
            h('figcaption', {}, 'Bilanz gegen andere KIs (besser platziert)'),
            h(
              'table',
              { class: 'results compact' },
              h('thead', {}, h('tr', {}, h('th', {}, 'Gegen'), h('th', {}, 'Spiele'), h('th', {}, 'Besser'), h('th', {}, 'Schlechter'), h('th', {}, 'Gleich'))),
              h(
                'tbody',
                {},
                ...versus.map(([id, v]) =>
                  h(
                    'tr',
                    {},
                    h('td', {}, aiName(id, agg.ais[id]?.name ?? id)),
                    h('td', {}, v.games),
                    h('td', {}, pct((v.ahead / v.games) * 100)),
                    h('td', {}, pct((v.behind / v.games) * 100)),
                    h('td', {}, pct((v.tied / v.games) * 100)),
                  ),
                ),
              ),
            ),
          )
        : '';

      const days = Object.keys(s.daily).sort();
      const trend =
        days.length >= 2
          ? lineChart(
              days.map((d) => {
                const [n, sum] = s.daily[d]!;
                const label = new Date(d).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' });
                return { label, value: sum / n, tip: `${label}: Ø ${pct(sum / n, 1)} in ${n} Spielen` };
              }),
              'Verlauf: Ø Sieg-% pro Tag',
            )
          : '';

      const mine = recent.filter((g) => g.players.some((p) => p.ai === s.id)).slice(0, 12);
      const games = mine.length
        ? h(
            'figure',
            { class: 'chart-wrap' },
            h('figcaption', {}, 'Letzte Spiele'),
            h(
              'div',
              { class: 'game-list' },
              ...mine.map((g) => {
                const me = g.players.find((p) => p.ai === s.id)!;
                const others = g.players.filter((p) => p !== me).map((p) => `${p.name} ${Math.round(p.winPercent)}%`);
                return h(
                  'div',
                  { class: 'game-row' },
                  h('span', { class: 'game-time' }, new Date(g.time).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' })),
                  h('span', { class: 'game-me' }, `${Math.round(me.winPercent)}%`),
                  h('span', { class: 'game-others' }, `vs. ${others.join(', ')}`),
                  me.lastError ? h('span', { class: 'game-error', title: me.lastError }, 'Fehler') : null,
                  replayIds.has(g.id)
                    ? h('button', { class: 'seg-btn', onclick: () => nav.go(arenaScreen({ replayId: g.id })) }, 'Ansehen')
                    : null,
                );
              }),
            ),
          )
        : '';

      const tech = h(
        'p',
        { class: 'stats-note' },
        `Ø Rechenzeit ${fmt(m.avgMs, 2)} ms/Zug · ${s.errors} Fehler insgesamt · ${versions} Version${versions === 1 ? '' : 'en'}` +
          (def?.author ? ` · Autor: ${def.author}` : ''),
      );

      return h(
        'div',
        { class: 'stats-detail-inner' },
        h('h2', { class: 'panel-title' }, aiName(s.id, s.name)),
        tiles,
        survivalNote,
        h('div', { class: 'chart-grid' }, histogram, placements, causes, perGame, nitro, trend, versusTable),
        games,
        tech,
      );
    }

    function localTools(): HTMLElement {
      const fileInput = h('input', { type: 'file', accept: '.json,application/json', class: 'hidden' });
      const msg = h('small', { class: 'hint' });
      fileInput.addEventListener('change', async () => {
        const file = fileInput.files?.[0];
        fileInput.value = '';
        if (!file) return;
        try {
          importLocalStats(await file.text());
          void render();
        } catch (err) {
          msg.textContent = err instanceof Error ? err.message : String(err);
        }
      });
      return h(
        'div',
        { class: 'stats-tools' },
        h(
          'button',
          {
            class: 'seg-btn',
            onclick: () => {
              const blob = new Blob([exportLocalStats()], { type: 'application/json' });
              const a = h('a', { href: URL.createObjectURL(blob), download: 'snake-arena-statistik.json' });
              a.click();
              setTimeout(() => URL.revokeObjectURL(a.href), 1000);
            },
          },
          'Exportieren',
        ),
        h('button', { class: 'seg-btn', onclick: () => fileInput.click() }, 'Importieren'),
        h(
          'button',
          {
            class: 'seg-btn danger',
            onclick: () => {
              if (confirm('Lokale Statistik wirklich löschen?')) {
                resetLocalStats();
                void render();
              }
            },
          },
          'Zurücksetzen',
        ),
        fileInput,
        msg,
      );
    }

    void render();
    const onKey = (e: KeyboardEvent) => {
      if (e.code === 'Escape') nav.go(menuScreen);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  };
}
