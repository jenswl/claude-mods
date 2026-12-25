import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

const PROJEKT = 'C:/arbeit/beispiel'
const ORDNER = `${PROJEKT}/.analysis/sitzungen`
const STUNDE = 60 * 60 * 1000
const zwei = (n: number) => String(n).padStart(2, '0')
const tag = new Date()
const HEUTE = `${tag.getFullYear()}-${zwei(tag.getMonth() + 1)}-${zwei(tag.getDate())}`

const PANE = {
  plugin: 'sitzungen',
  component: 'Pane',
  requestId: 'sitzungen',
  props: {
    title: 'Sitzungen',
    isFocused: false,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

function datei(kopf: Record<string, string>, rumpf = ''): string {
  const zeilen = Object.entries(kopf).map(([k, v]) => `${k}: ${v}`)
  return ['---', ...zeilen, '---', rumpf].join('\r\n')
}

const RUMPF = [
  '## Auftrag',
  'Etwas bauen.',
  '',
  '## Erfüllt',
  '- Teil A fertig',
  '- Teil B fertig',
  '',
  '## Offen',
  '- Teil C – wartet auf Jens',
  '',
  '## Probleme',
  '- keine',
  '',
  '## Nächster Schritt',
  '- Jens entscheidet C',
].join('\n')

function dateien(jetzt: number): Record<string, { text: string; mtimeMs: number }> {
  return {
    'haupt.md': {
      mtimeMs: jetzt - STUNDE,
      text: datei(
        {
          name: 'haupt',
          titel: 'Hauptsitzung',
          sitzung: 'local_haupt',
          eltern: '',
          ampel: 'gruen',
          fortschritt: '2/4',
          stand: `${HEUTE} 10:00`,
          wartet_auf: '',
          naechster_schritt: 'weiter',
        },
        RUMPF,
      ),
    },
    'kind.md': {
      mtimeMs: jetzt - STUNDE,
      text: datei(
        {
          name: 'kind',
          titel: 'Untersitzung',
          sitzung: 'local_kind',
          eltern: 'local_haupt',
          ampel: 'gelb',
          fortschritt: '6/8',
          stand: `${HEUTE} 11:00`,
          wartet_auf: 'Jens',
          naechster_schritt: 'Jens bestätigt V1–V8',
        },
        RUMPF,
      ),
    },
    'rot.md': {
      mtimeMs: jetzt - STUNDE,
      text: datei({
        name: 'rot',
        titel: 'Rote Sitzung',
        sitzung: 'local_rot',
        ampel: 'rot',
        stand: `${HEUTE} 09:00`,
      }),
    },
    'gelb.md': {
      mtimeMs: jetzt - STUNDE,
      text: datei({
        name: 'gelb',
        titel: 'Gelbe Sitzung',
        sitzung: 'local_gelb',
        ampel: 'gelb',
        fortschritt: '3/3',
        stand: `${HEUTE} 12:00`,
        wartet_auf: 'Messlauf',
      }),
    },
    'alt.md': {
      mtimeMs: jetzt - 30 * STUNDE,
      text: datei({
        name: 'alt',
        titel: 'Alte Sitzung',
        sitzung: 'local_alt',
        ampel: 'gruen',
        stand: '2026-12-18 09:00',
      }),
    },
    'fertig.md': {
      mtimeMs: jetzt - STUNDE,
      text: datei({
        name: 'fertig',
        titel: 'Fertige Sitzung',
        sitzung: 'local_fertig',
        ampel: 'gruen',
        fortschritt: '4/4',
        stand: `${HEUTE} 08:00`,
      }),
    },
    'kaputt.md': { mtimeMs: jetzt - STUNDE, text: 'nur Text ohne Kopfstück' },
    'halb.md': {
      mtimeMs: jetzt - STUNDE,
      text: datei({ name: 'halb', ampel: 'lila', fortschritt: 'viel' }),
    },
  }
}

type Dateien = ReturnType<typeof dateien>

/** Ein Dateisystem aus Ordnern mit Statusdateien; alles andere fehlt. */
function legeOrdner(on: On, ordner: Record<string, Dateien>) {
  const glatt = (p: string) => p.replace(/\\/g, '/')
  on('fs.exists', (_, e) => ({ value: Object.keys(ordner).some(o => `${o}/`.startsWith(`${glatt(e.path)}/`)) }))
  on('fs.list', (_, e) => {
    const p = glatt(e.path)
    const unterordner = new Set(Object.keys(ordner).filter(o => o.startsWith(`${p}/`)).map(o => o.slice(p.length + 1).split('/')[0]!))
    if (!ordner[p] && unterordner.size === 0) throw new Error(`fs.list ${p} failed: ENOENT`)
    return {
      value: [
        ...[...unterordner].map(name => ({ name, kind: 'dir' as const, size: 0, mtimeMs: 0, isLink: false })),
        ...Object.entries(ordner[p] ?? {}).map(([name, f]) => ({
          name,
          kind: 'file' as const,
          size: f.text.length,
          mtimeMs: f.mtimeMs,
          isLink: false,
        })),
      ],
    }
  })
  on('fs.read', (_, e) => {
    const p = glatt(e.path)
    const f = ordner[p.slice(0, p.lastIndexOf('/'))]?.[p.slice(p.lastIndexOf('/') + 1)]
    if (!f) throw new Error('ENOENT')
    return { value: f.text }
  })
}

function legeFs(on: On, d: Dateien) {
  legeOrdner(on, { [ORDNER]: d })
}

/** Wo die Sitzung läuft: ihr Ordner und das Repo dazu (bei einem Worktree dessen Hauptordner). */
function legeSitzung(on: On, root: string, repo: string | null) {
  on('session.root', () => ({ value: root }))
  on('session.repo', () => ({ value: repo === null ? null : { root: repo, remote: null, internal: false, name: null } }))
}

function legeEngine(on: On) {
  on('command.register', () => ({ value: { command: 'sitzungen' } }))
  on('tool.register', () => ({ value: { tool: 'mcp__sitzungen__stand' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  legeSitzung(on, 'C:\\arbeit\\beispiel', 'C:\\arbeit\\beispiel')
}

test('Karten in der verlangten Reihenfolge, Untersitzung unter der Eltern', async ($, on) => {
  const clock = mock.clock(on)
  legeEngine(on)
  legeFs(on, dateien(Date.now()))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.settle()

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  // Titelzeilen: mit Sitzungs-ID ein Knopf (↗ springt hin), sonst Text
  const titel = (await ui.findAll({ text: /^● / }))
    .filter(t => t.type !== 'Box')
    .map(t => t.text)
  expect(titel).toEqual([
    '● Rote Sitzung ↗',
    '● Gelbe Sitzung ↗',
    '● halb',
    '● kaputt.md',
    '● Hauptsitzung ↗',
    '● Untersitzung ↗',
    '● Fertige Sitzung ↗',
    '● Alte Sitzung ↗',
  ])

  // Untersitzung steckt in der Karte der Eltern
  const haupt = (await ui.findAll({ type: 'Box', text: /^● Hauptsitzung/ }))[0]
  expect(haupt?.text).toMatch(/┗ 1 Untersitzung● Untersitzung/)

  // eine Zeile: Balken x/y · Stand (heute nur Uhrzeit) · fertig
  expect(await ui.find({ type: 'Text', text: '▰▰▰▰▰▰▰▰▱▱ 6/8 · 11:00' })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /4\/4 · 08:00 · ✓ fertig/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /2\/4 · 10:00 · ✓ fertig/ })).toBeFalsy()
  // 3/3, aber gelb und wartet noch: nicht fertig
  expect(await ui.find({ type: 'Text', text: /3\/3 · 12:00 · Teilziele erledigt, Abschluss offen$/ })).toBeTruthy()
  // wartet auf, nächster Schritt, Erfüllt als Stichpunkte; „keine“ Probleme ausgeblendet
  expect(await ui.find({ type: 'Text', text: '⏳ Jens' })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: '→ Jens bestätigt V1–V8' })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: 'Erfüllt' })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: '• Teil B fertig' })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /^Probleme$/ })).toBeFalsy()
  // grau markiert: über 24 h unverändert
  expect(await ui.find({ type: 'Text', text: /unverändert seit 30 h/ })).toBeTruthy()
  // fehlerhafte und unvollständige Datei: Hinweis statt Absturz
  expect((await ui.find({ type: 'Text', text: /kaputt\.md: kein Kopfstück/ }))).toBeTruthy()
  expect((await ui.find({ type: 'Text', text: /Hinweis zu halb\.md: .*titel.*lila.*viel/ }))).toBeTruthy()
  await ui.unmount()
})

test('liest von selbst neu, im Terminal als Textliste', async ($, on) => {
  const clock = mock.clock(on)
  legeEngine(on)
  const d = dateien(Date.now())
  legeFs(on, d)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.settle()

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /^\[rot\] Rote Sitzung/ }))).toBeTruthy()
  expect((await ui.find({ type: 'Text', text: /^ {2}\[gelb\] Untersitzung 6\/8/ }))).toBeTruthy()
  expect((await ui.find({ type: 'Text', text: /^\[alt\] Alte Sitzung/ }))).toBeTruthy()

  d['neu.md'] = {
    mtimeMs: Date.now(),
    text: datei({ name: 'neu', titel: 'Neue Sitzung', ampel: 'rot', stand: `${HEUTE} 12:30` }),
  }
  await clock.advance(31_000)
  expect((await ui.find({ type: 'Text', text: /^\[rot\] Neue Sitzung/ }))).toBeTruthy()
  await ui.unmount()
})

test('noch keine Statusdateien: Hinweis, wohin sie gehören', async ($, on) => {
  const clock = mock.clock(on)
  legeEngine(on)
  legeOrdner(on, {})
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.settle()
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: `Noch keine Statusdateien. Erwartet: ${ORDNER}/<name>.md` })).toBeTruthy()
  await ui.unmount()
})

test('unlesbarer Ordner: Hinweis statt Absturz', async ($, on) => {
  const clock = mock.clock(on)
  legeEngine(on)
  on('fs.exists', () => ({ value: true }))
  on('fs.list', () => {
    throw new Error('EACCES')
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.settle()
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /Ordner nicht lesbar/ }))).toBeTruthy()
  await ui.unmount()
})

/** Die gezeigten Titel, wie das Werkzeug „stand“ sie nennt, und die erste Zeile mit dem Projekt. */
async function gezeigt($: Engine): Promise<{ projekt: string; titel: string[] }> {
  const { result } = (await $.tool.call({ tool: 'mcp__sitzungen__stand' } as never)) as unknown as { result: string }
  const zeilen = result.split('\n')
  return {
    projekt: zeilen[0]!,
    titel: zeilen.flatMap(z => /^ *\[[^\]]+\] (.+?) · /.exec(z)?.[1] ?? []).sort(),
  }
}

function eine(titel: string, mtimeMs: number): { text: string; mtimeMs: number } {
  return { mtimeMs, text: datei({ name: 'x', titel, ampel: 'gelb', stand: `${HEUTE} 10:00` }) }
}

const ANDERES = 'D:/anderes'
const BAUM = `${PROJEKT}/.claude/worktrees`

test('zeigt das Projekt der geöffneten Sitzung', async ($, on) => {
  legeSitzung(on, 'D:\\anderes\\', null)
  legeOrdner(on, { [ORDNER]: { 'a.md': eine('Beispiel', Date.now()) }, [`${ANDERES}/.analysis/sitzungen`]: { 'b.md': eine('Anderes', Date.now()) } })
  expect(await gezeigt($)).toEqual({ projekt: `1 Statusdateien zu ${ANDERES}`, titel: ['Anderes'] })
})

test('im Worktree zählt der Hauptordner, Dateien aus Worktrees kommen dazu', async ($, on) => {
  const jetzt = Date.now()
  legeSitzung(on, `${BAUM}/schritt-6`, PROJEKT)
  legeOrdner(on, {
    [ORDNER]: { 'haupt.md': eine('Haupt', jetzt), 'beide.md': eine('Beide, Hauptordner', jetzt), 'neuer.md': eine('Neuer, Hauptordner', jetzt - STUNDE) },
    [`${ORDNER}/archiv`]: { 'fertig.md': eine('Fertig', jetzt), 'wieder.md': eine('Wieder offen, alt', jetzt - STUNDE) },
    [`${BAUM}/schritt-6/.analysis/sitzungen`]: { 'schritt-6.md': eine('Schritt 6', jetzt), 'beide.md': eine('Beide, Worktree', jetzt - STUNDE) },
    [`${BAUM}/schritt-5/.analysis/sitzungen`]: { 'fertig.md': eine('Fertig, Kopie', jetzt - STUNDE), 'wieder.md': eine('Wieder offen', jetzt), 'neuer.md': eine('Neuer, Worktree', jetzt) },
    [`${BAUM}/ohne-status/docs`]: {},
  })
  expect(await gezeigt($)).toEqual({
    projekt: `5 Statusdateien zu ${PROJEKT}`,
    titel: ['Beide, Hauptordner', 'Haupt', 'Neuer, Worktree', 'Schritt 6', 'Wieder offen'],
  })
})

test('ein fest eingestellter Projektpfad geht vor', { options: { projekt: 'D:\\anderes' } }, async ($, on) => {
  legeSitzung(on, PROJEKT, PROJEKT)
  legeOrdner(on, { [ORDNER]: { 'a.md': eine('Beispiel', Date.now()) }, [`${ANDERES}/.analysis/sitzungen`]: { 'b.md': eine('Anderes', Date.now()) } })
  expect((await gezeigt($)).titel).toEqual(['Anderes'])
})

test('/sitzungen öffnet den Bereich', async ($, on) => {
  legeSitzung(on, PROJEKT, PROJEKT)
  legeFs(on, dateien(Date.now()))
  let geoeffnet = 0
  on('ui.open', () => {
    geoeffnet += 1
    return { value: { isPlaced: true } }
  })
  const antwort = await $.command.run({
    command: 'sitzungen',
    args: '',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: false, columns: 100 },
  })
  expect(geoeffnet).toBe(1)
  expect(JSON.stringify(antwort)).toMatch(/8 Statusdateien/)
})

test('Klick auf den Titel öffnet die Sitzung daneben', async ($, on) => {
  const clock = mock.clock(on)
  legeEngine(on)
  legeFs(on, dateien(Date.now()))
  const rufe: unknown[] = []
  on('tool.call', (_, e) => {
    rufe.push(e)
    return { result: 'ok' }
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.settle()
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'springe-kind.md' })
  expect(rufe).toHaveLength(1)
  expect(rufe[0]).toMatchObject({
    tool: 'mcp__ccd_window__open_session_in',
    session_id: 'local_kind',
    target: 'split',
  })
  await ui.unmount()
})

test('Kürzel bekommen eine Mini-Legende', async ($, on) => {
  const clock = mock.clock(on)
  legeEngine(on)
  const jetzt = Date.now()
  legeFs(on, {
    'kuerzel.md': {
      mtimeMs: jetzt,
      text: datei(
        {
          name: 'kuerzel',
          titel: 'Kürzel',
          ampel: 'gelb',
          stand: `${HEUTE} 12:05`,
          wartet_auf: 'Jens',
          naechster_schritt: 'Jens bestätigt V1–V8 und gibt S5 (Pakete herauslösen) frei; danach S7',
        },
        [
          '## Offen',
          '- V1–V8 (vorläufige Entscheidungen: Codeweg, Schalter) – wartet auf Jens.',
          '- S7 Abnahme in der App (alle Prüfungen) – wartet auf S5.',
        ].join('\n'),
      ),
    },
    'legende.md': {
      mtimeMs: jetzt,
      text: datei(
        { name: 'legende', titel: 'Mit Legende', ampel: 'gelb', stand: `${HEUTE} 12:00`, naechster_schritt: 'Jens führt N10 durch' },
        ['## Legende', '- N10: Lesbarkeitstest mit fünf Personen'].join('\n'),
      ),
    },
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.settle()
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const zeilen = (await ui.findAll({ type: 'Text', text: / = / })).map(t => t.text.trim())
  expect(zeilen).toEqual([
    'V1–V8 = vorläufige Entscheidungen: Codeweg, Schalter',
    'S7 = Abnahme in der App (alle Prüfungen)',
    'N10 = Lesbarkeitstest mit fünf Personen',
  ])
  await ui.unmount()
})
