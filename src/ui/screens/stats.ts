import { findAi } from '../../ai/registry';
import { ENGINE_VERSION, ITEM_TYPES, TOURNAMENT_CONFIG, type DeathCause } from '../../engine';
import { ranking, summarize, type AggregateFile, type AiStats, type RankingFilter } from '../../stats/aggregate';
import {
  emptyFilter,
  GAME_EVENTS,
  hasEvent,
  isFilterActive,
  matchesFilter,
  participantsOf,
  winnersOf,
  type GameEvent,
  type GameFilter,
} from '../../stats/gameFilter';
import { isHumanId, profileNameOf } from '../../stats/profiles';
import {
  exportLocalStats,
  importLocalStats,
  loadGlobalData,
  loadLocalStats,
  loadReplayFile,
  resetLocalStats,
  type GlobalData,
} from '../../stats/localStore';
import { loadLocalReplay, localReplayIds } from '../../stats/replayStore';
import { pickReplayFile } from '../replayFiles';
import type { GameRecord, Replay } from '../../stats/types';
import { barList, columnChart, divergingBarList, lineChart, statTile } from '../charts';
import { formatTime, h } from '../dom';
import { enableKeyNav, keepFocus, radioGroup } from '../keyNav';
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
const ITEM_NAMES: Record<string, string> = { triple: 'Triple', shield: 'Schild', heavy: 'Heavy', rapid: 'Rapid Fire' };

/** Anzeigename: aus der KI-Datei bzw. dem Profil, sonst der gespeicherte Name. */
const aiName = (id: string, fallback: string) =>
  (findAi(id)?.name ?? profileNameOf(id) ?? (id === 'human' ? 'Gast' : fallback.replace(/\s+\d+$/, '') || fallback)).toUpperCase();

const WHO: [RankingFilter, string][] = [
  ['all', 'Alle'],
  ['ai', 'KIs'],
  ['human', 'Menschen'],
];
const GAMES_PAGE = 30;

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
    const prefs = load<{ source: Source; who: RankingFilter }>('snakearena.statsView.v1', { source: 'global', who: 'all' });
    let source: Source = opts.source ?? prefs.source;
    let who: RankingFilter = prefs.who;
    const savePrefs = () => save('snakearena.statsView.v1', { source, who });
    let filter: GameFilter = emptyFilter();
    let shownGames = GAMES_PAGE;
    let selected: string | null = opts.ai ?? null;
    let global: GlobalData | null | undefined;

    const body = h('div', { class: 'stats-body' });
    const sourceSeg = radioGroup(h('div', { class: 'segmented' }));
    const renderSourceSeg = () =>
      sourceSeg.replaceChildren(
        ...(
          [
            ['global', 'Global (KI-Turniere)'],
            ['local', 'Lokal (Browser)'],
          ] as const
        ).map(([v, label]) =>
          h(
            'button',
            {
              class: `seg${source === v ? ' selected' : ''}`,
              onclick: () => {
                source = v;
                filter = emptyFilter();
                savePrefs();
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
            h('button', { class: 'seg-btn', title: 'Gespeicherte Replay-Datei abspielen', onclick: () => void openReplayFile() }, 'Replay laden'),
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
        replayIds = await localReplayIds();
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

      // Global gibt es nur KI-Turniere: dort keine Auswahl KIs/Menschen
      const showWho = source === 'local';
      const list = ranking(agg, 1, showWho ? who : 'all');
      if (!selected || !list.some((s) => s.id === selected)) selected = list[0]?.id ?? null;
      const whoSeg = radioGroup(
        h(
          'div',
          { class: 'segmented ranking-filter' },
          ...WHO.map(([v, label]) =>
            h(
              'button',
              {
                class: `seg${who === v ? ' selected' : ''}`,
                onclick: () => {
                  if (who === v) return;
                  who = v;
                  savePrefs();
                  void render().then(() => body.querySelector<HTMLElement>('.ranking-filter .seg.selected')?.focus({ preventScroll: true }));
                },
              },
              label,
            ),
          ),
        ),
      );
      const gamesEl = h('section', { class: 'panel stats-games', id: 'stats-games' });
      const renderGamesPanel = () => keepFocus(gamesEl, () => gamesEl.replaceChildren(...gamesPanel(recent, replayIds, renderGamesPanel).filter((e): e is HTMLElement => !!e)));
      renderGamesPanel();
      body.replaceChildren(
        h(
          'div',
          { class: 'stats-grid' },
          h(
            'section',
            { class: 'panel stats-ranking' },
            h('h2', { class: 'panel-title' }, 'Rangliste'),
            showWho ? whoSeg : null,
            list.length
              ? rankingTable(list)
              : h(
                  'p',
                  { class: 'stats-empty' },
                  showWho && who === 'human' ? 'Noch keine Spiele mit Spielerprofil.' : 'Keine Einträge.',
                ),
            footer,
          ),
          h(
            'section',
            { class: 'panel stats-detail' },
            selected
              ? detail(agg, agg.ais[selected]!, () => {
                  filter = { ...emptyFilter(), with: [selected!] };
                  shownGames = GAMES_PAGE;
                  renderGamesPanel();
                  gamesEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
                })
              : '',
          ),
        ),
        gamesEl,
      );
    }

    /** Replay-Datei wählen und abspielen. */
    async function openReplayFile() {
      try {
        const replay = await pickReplayFile();
        if (replay) nav.go(arenaScreen({ replay, source: 'local', label: 'Replay-Datei' }));
      } catch (err) {
        alert(err instanceof Error ? err.message : String(err));
      }
    }

    /** Replay laden (global vom Server, lokal aus dem Browser) und in der Arena abspielen. */
    async function watch(id: string, btn: HTMLButtonElement) {
      btn.disabled = true;
      const replay = source === 'global' ? await loadReplayFile<Replay>(id) : await loadLocalReplay(id);
      if (replay) nav.go(arenaScreen({ replay, source }));
      else {
        btn.textContent = 'Nicht verfügbar';
      }
    }

    /** „Letzte Spiele“ mit Filtern (Teilnehmer, Sieger, Ereignis, Spielerzahl). */
    function gamesPanel(recent: GameRecord[], replayIds: Set<string>, rerender: () => void): (HTMLElement | null)[] {
      const people = [...participantsOf(recent)]
        .map(([id, name]) => ({ id, name: aiName(id, name) }))
        .sort((a, b) => Number(isHumanId(b.id)) - Number(isHumanId(a.id)) || a.name.localeCompare(b.name, 'de'));
      const nameById = new Map(people.map((p) => [p.id, p.name]));
      const update = (patch: Partial<GameFilter>) => {
        filter = { ...filter, ...patch };
        shownGames = GAMES_PAGE;
        rerender();
      };
      const select = (label: string, value: string, options: [string, string][], onChange: (v: string) => void) => {
        const el: HTMLSelectElement = h(
          'select',
          { class: 'input select', 'aria-label': label, onchange: () => onChange(el.value) },
          ...options.map(([v, text]) => h('option', { value: v, selected: v === value }, text)),
        );
        return h('label', { class: 'filter-field' }, h('span', { class: 'filter-label' }, label), el);
      };
      const personOptions = (exclude: string[] = []): [string, string][] =>
        people.filter((p) => !exclude.includes(p.id)).map((p) => [p.id, isHumanId(p.id) ? `${p.name} (Mensch)` : p.name]);
      const counts = [...new Set(recent.map((g) => g.players.length))].sort((a, b) => a - b);

      const withChips = filter.with.map((id) =>
        h(
          'span',
          { class: 'upload-chip' },
          nameById.get(id) ?? aiName(id, id),
          h(
            'button',
            {
              class: 'chip-remove',
              title: 'Entfernen',
              'aria-label': `${nameById.get(id) ?? id} entfernen`,
              onclick: () => update({ with: filter.with.filter((x) => x !== id) }),
            },
            '×',
          ),
        ),
      );
      const addWith = personOptions(filter.with);
      const controls = h(
        'div',
        { class: 'game-filters' },
        h(
          'div',
          { class: 'filter-field filter-with' },
          h('span', { class: 'filter-label' }, 'Mit'),
          h(
            'div',
            { class: 'filter-chips' },
            ...withChips,
            addWith.length
              ? (() => {
                  const el: HTMLSelectElement = h(
                    'select',
                    {
                      class: 'input select',
                      'aria-label': 'Teilnehmer hinzufügen',
                      onchange: () => el.value && update({ with: [...filter.with, el.value] }),
                    },
                    h('option', { value: '', selected: true }, filter.with.length ? '+ und …' : 'Alle'),
                    ...addWith.map(([v, text]) => h('option', { value: v }, text)),
                  );
                  return el;
                })()
              : null,
          ),
        ),
        select('Sieger', filter.winner, [['', 'Egal'], ...personOptions()], (v) => update({ winner: v })),
        select(
          'Ereignis',
          filter.event,
          [
            ['', 'Egal'],
            ...(Object.entries(GAME_EVENTS) as [GameEvent, string][]).filter(
              ([e]) => source === 'local' || (e !== 'humans' && e !== 'aisonly'),
            ),
          ],
          (v) => update({ event: v as GameEvent | '' }),
        ),
        select('Spieler', String(filter.players), [['0', 'Egal'], ...counts.map((n) => [String(n), String(n)] as [string, string])], (v) =>
          update({ players: Number(v) }),
        ),
        isFilterActive(filter) ? h('button', { class: 'seg-btn', onclick: () => update(emptyFilter()) }, 'Zurücksetzen') : null,
      );

      const matching = recent.filter((g) => matchesFilter(g, filter));
      const list = matching.slice(0, shownGames);
      const rows = list.map((g) => {
        const winners = new Set(winnersOf(g));
        const ordered = [...g.players].sort((a, b) => a.rank - b.rank);
        const errors = g.players.filter((p) => p.lastError);
        const tags = [
          g.players.length === 1 ? 'Solo' : null,
          g.aborted ? GAME_EVENTS.aborted : null,
          hasEvent(g, 'heavykill') ? 'Heavy-Kill' : null,
        ].filter(Boolean) as string[];
        return h(
          'div',
          { class: 'game-row' },
          h('span', { class: 'game-time' }, new Date(g.time).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' })),
          h(
            'span',
            { class: 'game-others' },
            ...ordered.map((p) =>
              h(
                'span',
                {
                  class: `game-player${winners.has(p.ai) && p.rank === 1 ? ' winner' : ''}${filter.with.includes(p.ai) ? ' hl' : ''}`,
                  style: { color: p.color },
                  title: p.unfinished ? 'lebte noch beim Abbruch' : '',
                },
                `${p.unfinished ? '' : `${p.rank}. `}${aiName(p.ai, p.name)}`,
                h('small', {}, p.unfinished ? ' –' : ` ${Math.round(p.winPercent)}%`),
              ),
            ),
          ),
          ...tags.map((t) => h('span', { class: 'game-tag' }, t)),
          errors.length
            ? h('span', { class: 'game-error', title: errors.map((p) => `${p.name}: ${p.lastError}`).join('\n') }, 'Fehler')
            : null,
          replayIds.has(g.id) && g.engineVersion === ENGINE_VERSION
            ? h('button', { class: 'seg-btn', title: `Replay #${g.id} ansehen`, onclick: (e: MouseEvent) => void watch(g.id, e.currentTarget as HTMLButtonElement) }, 'Ansehen')
            : null,
        );
      });

      return [
        h('h2', { class: 'panel-title' }, 'Letzte Spiele'),
        controls,
        h(
          'p',
          { class: 'stats-note' },
          isFilterActive(filter)
            ? `${matching.length} von ${recent.length} gespeicherten Spielen passen`
            : `${recent.length} gespeicherte Spiele`,
        ),
        rows.length
          ? h('div', { class: 'game-list' }, ...rows)
          : h('p', { class: 'stats-empty' }, recent.length ? 'Keine Spiele passen zum Filter.' : 'Noch keine Spiele.'),
        matching.length > list.length
          ? h(
              'div',
              { class: 'stats-tools' },
              h(
                'button',
                {
                  class: 'seg-btn',
                  onclick: () => {
                    shownGames += GAMES_PAGE;
                    rerender();
                  },
                },
                `Mehr anzeigen (${matching.length - list.length})`,
              ),
            )
          : null,
      ];
    }

    /** Tooltip zur Rechenzeit: Budgetnutzung und Hinweis auf die Plattform. */
    function computeTitle(m: ReturnType<typeof summarize>): string {
      const share = m.budgetShare !== null ? `, ${pct(m.budgetShare * 100)} des Zeitbudgets genutzt` : '';
      return `Ø ${fmt(m.avgMs, 2)} ms pro Zug${share}. Turnier: natives Python, lokal: Browser (Pyodide, deutlich langsamer)`;
    }

    function rankingTable(list: AiStats[]): HTMLElement {
      return h(
        'table',
        { class: 'results ranking' },
        h(
          'thead',
          {},
          h('tr', {}, h('th', {}, '#'), h('th', {}, 'Name'), h('th', {}, 'Spiele'), h('th', {}, 'Platzquote'), h('th', {}, 'Siegquote'), h('th', {}, 'Überlebenszeit')),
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
                    // Fokus nach dem Neuaufbau wieder auf die gewählte Zeile
                    void render().then(() => body.querySelector<HTMLElement>('tr.clickable.own')?.focus({ preventScroll: true }));
                  }
                },
              },
              h('td', {}, i + 1),
              h('td', {}, aiName(s.id, s.name), isHumanId(s.id) && who === 'all' ? h('small', { class: 'human-mark', title: 'Mensch' }, ' ☺') : null),
              h('td', {}, s.games.toLocaleString('de-DE')),
              h(
                'td',
                { class: 'bar-cell' },
                h('span', { class: 'bar-track small' }, h('i', { class: 'bar-fill', style: { width: `${m.avgWinPercent}%` } })),
                pct(m.avgWinPercent, 1),
              ),
              h('td', { title: `${s.wins.toLocaleString('de-DE')} Siege in ${s.games.toLocaleString('de-DE')} Spielen` }, pct(m.winRate * 100)),
              h(
                'td',
                { title: `Ø ${formatTime(m.avgSurvivedTicks * (TOURNAMENT_CONFIG.tickMs ?? 85))} min (${Math.round(m.avgSurvivedTicks)} Ticks) überlebt` },
                pct(m.avgSurvivedFraction * 100),
              ),
            );
          }),
        ),
      );
    }

    function detail(agg: AggregateFile, s: AiStats, showGames: () => void): HTMLElement {
      const m = summarize(s);
      const def = findAi(s.id);
      const tickMs = TOURNAMENT_CONFIG.tickMs ?? 85;
      const versions = Object.keys(s.versions).length;

      const tiles = h(
        'div',
        { class: 'stat-tiles' },
        statTile('Spiele', s.games.toLocaleString('de-DE')),
        statTile('Platzquote', pct(m.avgWinPercent, 1)),
        statTile('Siegquote', pct(m.winRate * 100, 1), `${s.wins.toLocaleString('de-DE')} Siege`),
        statTile('Überlebenszeit', pct(m.avgSurvivedFraction * 100, 1), 'der Spielzeit'),
      );

      const histogram = columnChart(
        s.histogram.map((n, i) => ({
          label: `${i * 10}`,
          value: n,
          tip: `${i * 10} % Platzquote: ${n} Spiele (${pct((n / Math.max(1, s.games)) * 100)})`,
        })),
        { title: 'Häufigkeit der Platzquoten' },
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
        // Quer zu den Ursachen: Ausscheiden, während die KI ohne eigenen Befehl geradeaus fuhr (nur KIs)
        isHumanId(s.id)
          ? []
          : [
              ['Timeout', 'einer Zeitüberschreitung', s.timeoutDeaths ?? 0] as const,
              ['Fehler', 'einem Fehler im KI-Skript', s.errorDeaths ?? 0] as const,
            ].map(([what, why, n]) => ({
              label: `davon nach ${what}`,
              value: n,
              display: pct((n / Math.max(1, s.games)) * 100),
              tip: `${n} von ${s.games} Spielen endeten im Tick nach ${why} (KI fuhr ohne Steuerbefehl geradeaus)`,
            })),
      );

      // Pro-Spiel-Kennzahlen im Vergleich zum Durchschnitt aller KIs (jede KI zählt gleich)
      const metrics: {
        label: string;
        get: (a: AiStats) => number;
        digits: number;
        lowerIsBetter?: boolean;
        /** Anzeige des Gesamtwerts (Standard: ganze Zahl). */
        total?: (sum: number) => string;
      }[] = [
        { label: 'Schüsse', get: (a) => a.shots / a.games, digits: 1 },
        { label: 'Zerstörte Segmente', get: (a) => a.segmentsDestroyed / a.games, digits: 1 },
        { label: 'Kills', get: (a) => a.kills / a.games, digits: 2 },
        { label: 'Heavy-Shot-Kills', get: (a) => (a.heavyKills ?? 0) / a.games, digits: 3 },
        { label: 'Nitro-Einsätze', get: (a) => (a.nitroUses ?? 0) / a.games, digits: 2 },
        {
          label: 'Nitro-Zeit',
          get: (a) => (a.nitroTicks ?? 0) / a.games,
          digits: 1,
          total: (sum) => `${Math.round(sum).toLocaleString('de-DE')} Ticks (≈ ${formatTime(sum * tickMs)} min)`,
        },
        ...(isHumanId(s.id)
          ? []
          : [
              { label: 'Timeouts', get: (a: AiStats) => (a.timeouts ?? 0) / a.games, digits: 2, lowerIsBetter: true },
              { label: 'Fehler', get: (a: AiStats) => a.errors / a.games, digits: 2, lowerIsBetter: true },
            ]),
        ...ITEM_TYPES.map((t) => ({
          label: `Item ${ITEM_NAMES[t] ?? t}`,
          get: (a: AiStats) => (a.items[t] ?? 0) / a.games,
          digits: 2,
        })),
      ];
      const pool = Object.values(agg.ais).filter((a) => a.games > 0 && !isHumanId(a.id));
      const perGame = divergingBarList(
        metrics.map((mt) => {
          const value = mt.get(s);
          const mean = pool.reduce((sum, a) => sum + mt.get(a), 0) / Math.max(1, pool.length);
          const sum = value * s.games;
          return {
            label: mt.label,
            value,
            mean,
            display: fmt(value, mt.digits),
            meanDisplay: fmt(mean, mt.digits),
            lowerIsBetter: mt.lowerIsBetter,
            totalDisplay: `${mt.total ? mt.total(sum) : Math.round(sum).toLocaleString('de-DE')} in ${s.games.toLocaleString('de-DE')} Spielen`,
          };
        }),
        'Pro Spiel im Vergleich',
      );

      const versus = Object.entries(s.versus).sort((a, b) => b[1].games - a[1].games);
      const versusTable = versus.length
        ? h(
            'figure',
            { class: 'chart-wrap' },
            h('figcaption', {}, 'Bilanz gegen andere (besser platziert)'),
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
                    ...[
                      [v.ahead, 'besser'],
                      [v.behind, 'schlechter'],
                      [v.tied, 'gleich'],
                    ].map(([n, what]) =>
                      h(
                        'td',
                        { title: `${n} von ${v.games} Spielen ${what} platziert` },
                        pct(((n as number) / v.games) * 100),
                        h('small', { class: 'abs' }, ` (${n})`),
                      ),
                    ),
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
              'Verlauf: Platzquote pro Tag',
            )
          : '';

      const human = isHumanId(s.id);
      const fact = (label: string, value: string, sub?: string, title?: string) =>
        h('div', { class: 'fact', title }, h('dt', {}, label), h('dd', {}, value, sub ? h('small', {}, ` ${sub}`) : null));
      const facts = h(
        'dl',
        { class: 'stat-facts' },
        fact('Überlebt', `${formatTime(m.avgSurvivedTicks * tickMs)} min`, `im Mittel (${Math.round(m.avgSurvivedTicks).toLocaleString('de-DE')} Ticks)`),
        human
          ? null
          : fact(
              'Rechenzeit',
              `${fmt(m.avgMs, 2)} ms/Zug`,
              `im Mittel${m.budgetShare !== null ? ` (${pct(m.budgetShare * 100)} des Zeitbudgets)` : ''}`,
              computeTitle(m),
            ),
        human ? null : fact('Timeouts', (s.timeouts ?? 0).toLocaleString('de-DE'), `(${fmt(m.timeoutsPerGame, 2)} pro Spiel)`),
        human ? null : fact('Fehler', s.errors.toLocaleString('de-DE'), `(${fmt(m.errorsPerGame, 2)} pro Spiel)`),
        human || !versions ? null : fact('Versionen', versions.toLocaleString('de-DE')),
        def?.author ? fact('Autor', def.author) : null,
      );

      return h(
        'div',
        { class: 'stats-detail-inner' },
        h('h2', { class: 'panel-title' }, aiName(s.id, s.name)),
        tiles,
        facts,
        h('div', { class: 'chart-grid' }, histogram, placements, causes, perGame, trend, versusTable),
        h('div', { class: 'stats-tools' }, h('button', { class: 'seg-btn', onclick: showGames }, `Spiele von ${aiName(s.id, s.name)} anzeigen`)),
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
    const stopNav = enableKeyNav(root);
    return () => {
      stopNav();
      window.removeEventListener('keydown', onKey);
    };
  };
}
