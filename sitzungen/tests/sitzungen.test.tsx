import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

const PROJEKT = 'C:/arbeit/beispiel'
const ORDNER = `${PROJEKT}/.analysis/sitzungen`
const STUNDE = 60 * 60 * 1000
const zwei = (n: number) => String(n).padStart(2, '0')
const tag = new Date()
const HEUTE = `${tag.getFullYear()}-${zwei(tag.getMonth() + 1)}-${zwei(tag.getDate())}`

/** Feste Uhrzeit für Dateien ohne Feld „stand“, damit die Reihenfolge nicht von der Tageszeit abhängt. */
const HALB_ZWOELF = new Date(tag.getFullYear(), tag.getMonth(), tag.getDate(), 11, 30).getTime()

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
    'kaputt.md': { mtimeMs: HALB_ZWOELF, text: 'nur Text ohne Kopfstück' },
    'halb.md': {
      mtimeMs: HALB_ZWOELF,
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

function legeEngine(on: On, beimOeffnen: () => void = () => undefined) {
  on('command.register', () => ({ value: { command: 'sitzungen' } }))
  on('tool.register', () => ({ value: { tool: 'mcp__sitzungen__stand' } }))
  on('ui.open', () => {
    beimOeffnen()
    return { value: { isPlaced: true } }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  legeSitzung(on, 'C:\\arbeit\\beispiel', 'C:\\arbeit\\beispiel')
  mock.store(on)
}

type Zeile = { sessionId: string; state?: string; isArchived?: boolean; [feld: string]: unknown }

/** Die Sitzungsverwaltung der Desktop-App: Liste ohne die eigene und ohne archivierte Sitzungen. */
function legeApp(on: On, ich: string, zeilen: Zeile[]) {
  const rufe: string[] = []
  const voll = zeilen.map(z => ({ title: z.sessionId, cwd: 'C:\\arbeit\\beispiel', isArchived: false, lastActivityAt: new Date().toISOString(), ...z }))
  on('tool.call', { tool: /^mcp__ccd_session_mgmt__/ }, (_, e) => {
    const r = e as unknown as { tool: string; session_id?: string }
    rufe.push(`${r.tool.replace('mcp__ccd_session_mgmt__', '')} ${r.session_id ?? ''}`.trim())
    if (r.tool.endsWith('list_sessions')) return { result: JSON.stringify(voll.filter(z => z.sessionId !== ich && !z.isArchived)) }
    const z = voll.find(v => v.sessionId === (r.session_id === 'self' ? ich : r.session_id))
    return z ? { result: JSON.stringify(z) } : { result: `Session ${r.session_id} not found`, isError: true }
  })
  return rufe
}

/** Was der Bereich zeigt, Zeile für Zeile (nur die innersten Texte und Knöpfe). */
async function starte($: Engine, clock: { settle: () => Promise<unknown> }) {
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.settle()
  return $.ui.mount({ ...PANE, surface: 'desktop' })
}

test('ohne App: Gruppen nur aus den Statusdateien, Fertiges zugeklappt', async ($, on) => {
  const clock = mock.clock(on)
  legeEngine(on)
  legeFs(on, dateien(Date.now()))
  const ui = await starte($, clock)
  const titel = (await ui.findAll({ text: /^[●◐] / })).filter(t => t.type !== 'Box').map(t => t.text)
  expect(titel).toEqual([
    '● Rote Sitzung ↗',
    // wartet auf Jens: steht oben, obwohl die Elternsitzung nur „offen“ ist
    '● Untersitzung ↗',
    '● Gelbe Sitzung ↗',
    '● halb',
    '● kaputt.md',
    '● Hauptsitzung ↗',
    '● Untersitzung · steht oben',
    '● Alte Sitzung ↗',
  ])
  expect(await ui.find({ type: 'Text', text: 'unter: Hauptsitzung' })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /App gibt keine Auskunft/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: '▸ Fertig (1)' })).toBeTruthy()
  await ui.press({ key: 'schalte-fertig' })
  expect(await ui.find({ text: '● Fertige Sitzung ↗' })).toBeTruthy()
  // fehlerhafte und unvollständige Datei: Hinweis statt Absturz
  expect(await ui.find({ type: 'Text', text: /kaputt\.md: kein Kopfstück/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /Hinweis zu halb\.md: .*titel.*lila.*viel/ })).toBeTruthy()
  await ui.unmount()
})

test('Details erst auf Klick', async ($, on) => {
  const clock = mock.clock(on)
  legeEngine(on)
  const d = dateien(Date.now())
  legeFs(on, { 'kind.md': d['kind.md']! })
  const ui = await starte($, clock)
  expect(await ui.find({ type: 'Text', text: '• Teil B fertig' })).toBeFalsy()
  await ui.press({ key: 'mehr-local_kind' })
  expect(await ui.find({ type: 'Text', text: '• Teil B fertig' })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /▰▰▰▰▰▰▰▰▱▱ 6\/8 · Stand 11:00/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /^Probleme$/ })).toBeFalsy()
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
  expect(await ui.find({ type: 'Text', text: 'Problem (1)' })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /^- Untersitzung 6\/8 .* unter: Hauptsitzung/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /^ {2}- Untersitzung · steht oben/ })).toBeTruthy()
  d['neu.md'] = {
    mtimeMs: Date.now(),
    text: datei({ name: 'neu', titel: 'Neue Sitzung', ampel: 'rot', stand: `${HEUTE} 12:30` }),
  }
  await clock.advance(31_000)
  expect(await ui.find({ type: 'Text', text: /^- Neue Sitzung/ })).toBeTruthy()
  await ui.unmount()
})

const vor = (ms: number) => {
  const d = new Date(Date.now() - ms)
  return `${d.getFullYear()}-${zwei(d.getMonth() + 1)}-${zwei(d.getDate())} ${zwei(d.getHours())}:${zwei(d.getMinutes())}`
}

function status(name: string, felder: Record<string, string>, ms: number) {
  return { mtimeMs: Date.now(), text: datei({ name, titel: name, ampel: 'gelb', stand: vor(ms), ...felder }) }
}

test('Abgleich mit der App: Archiviertes weg, Laufendes ohne Datei da, der Zustand der App geht vor', async ($, on) => {
  const clock = mock.clock(on)
  legeEngine(on)
  const rufe = legeApp(on, 'local_ich', [
    { sessionId: 'local_ich', state: 'working', title: 'Koordination' },
    { sessionId: 'local_a', state: 'working', title: 'Ohne Datei', startedBy: 'local_ich' },
    { sessionId: 'local_b', state: 'working', title: 'B', startedBy: 'local_ich' },
    { sessionId: 'local_c', state: 'needs_input', title: 'C' },
    { sessionId: 'local_d', state: 'idle', title: 'Ruhende' },
    { sessionId: 'local_e', isArchived: true },
    { sessionId: 'local_f', state: 'needs_input', cwd: 'D:\\anderes' },
  ])
  legeFs(on, {
    // meldet noch „wartet auf Jens“, arbeitet aber längst wieder
    'b.md': status('b', { sitzung: 'local_b', wartet_auf: 'Jens' }, 12 * STUNDE),
    // meldet „fertig“, die App wartet auf eine Eingabe
    'c.md': status('c', { sitzung: 'local_c', ampel: 'gruen', fortschritt: '6/6' }, STUNDE),
    'e.md': status('e', { sitzung: 'local_e', wartet_auf: 'Jens' }, 80 * STUNDE),
    'weg.md': status('weg', { sitzung: 'local_geloescht', wartet_auf: 'Jens' }, 80 * STUNDE),
    'ohne.md': status('ohne', { wartet_auf: 'Jens' }, 80 * STUNDE),
  })
  const ui = await starte($, clock)
  const titel = (await ui.findAll({ text: /^[●◐] / })).filter(t => t.type !== 'Box').map(t => t.text)
  expect(titel[0]).toBe('● c ↗')
  expect(titel[1]).toBe('◐ Koordination ↗')
  expect(titel.slice(2).sort()).toEqual(['◐ Ohne Datei ↗', '◐ b ↗'])
  expect(await ui.find({ type: 'Text', text: 'Die Sitzung wartet auf deine Eingabe' })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /Statusdatei vor 12 h geschrieben, seither weitergearbeitet/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: '▸ Alt, keiner Sitzung zugeordnet (1)' })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: '▸ Ruht, ohne Statusdatei (1)' })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: '2 Statusdateien archivierter Sitzungen ausgeblendet' })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /Andere Projekte: 0 arbeiten, 1 warten auf dich/ })).toBeTruthy()

  // Nachgeschlagene Sitzungen werden nicht bei jedem Durchgang neu erfragt
  const einzeln = () => rufe.filter(r => r === 'get_session local_e').length
  expect(einzeln()).toBe(1)
  await clock.advance(65_000)
  expect(einzeln()).toBe(1)
  await ui.unmount()
})

test('langer Lauf: Ziel, aktuelle Aufgabe und Unteragenten ohne neue Statusdatei', async ($, on) => {
  const clock = mock.clock(on, { now: Date.now() })
  legeEngine(on)
  legeApp(on, 'local_ich', [{ sessionId: 'local_ich', state: 'working', title: 'Langer Lauf' }])
  legeFs(on, {})
  on('command.run', () => ({ text: '' }))
  on('prompt.submit', (_, e) => ({ text: e.text }) as never)
  on('session.state', (_, e) => ({ status: e.status }))
  on('agent.list', () => ({
    value: [{ id: 'a1', description: 'Teil prüfen', type: 'general-purpose', status: 'running', kind: 'local_agent', taskStatus: 'running' }] as never,
  }))
  on('tool.call', { tool: /^mcp__ccd_turn__/ }, () => ({ result: 'ok' }))
  const ui = await starte($, clock)

  await $.command.run({ command: 'goal', args: 'Alle Aufträge ausführen', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 100 } })
  const plan = (eingabe: object) => $.tool.call({ tool: 'mcp__ccd_turn__update_plan', ...eingabe } as never)
  await plan({ items: [{ content: 'Lesen', status: 'in_progress' }, { content: 'Bauen', status: 'pending' }] })
  await plan({ advance: true })
  await $.session.state({ status: 'busy' })
  await clock.settle()
  expect(await ui.find({ type: 'Text', text: /^Ziel: Alle Aufträge ausführen · seit/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: 'Jetzt: Bauen (2/2)' })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /^1 Unteragent: Teil prüfen · gerade aktiv/ })).toBeTruthy()

  // Eine Pause (Hintergrundlauf) löscht das Ziel nicht …
  await $.session.state({ status: 'idle' })
  await clock.advance(60_000)
  await $.session.state({ status: 'busy' })
  await clock.settle()
  expect(await ui.find({ type: 'Text', text: /^Ziel:/ })).toBeTruthy()
  // … eine neue Eingabe in die ruhende Sitzung schon.
  await $.session.state({ status: 'idle' })
  await $.prompt.submit({ text: 'Und jetzt etwas anderes', origin: { kind: 'composer' } } as never)
  await $.session.state({ status: 'busy' })
  await clock.settle()
  expect(await ui.find({ type: 'Text', text: /^Ziel:/ })).toBeFalsy()
  await ui.unmount()
})

for (const [wo, eltern, erwartet] of [['Hauptsitzung', '', 1], ['Untersitzung', 'local_haupt', 0]] as const) {
  test(`öffnet sich von selbst: ${wo}`, async ($, on) => {
    const clock = mock.clock(on)
    let geoeffnet = 0
    legeEngine(on, () => (geoeffnet += 1))
    legeApp(on, 'local_ich', [{ sessionId: 'local_ich', parentSessionId: eltern }])
    legeFs(on, dateien(Date.now()))
    await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
    await clock.settle()
    expect(geoeffnet).toBe(erwartet)
  })
}

test('„nichts“ gilt nicht als Warten', async ($, on) => {
  const clock = mock.clock(on)
  legeEngine(on)
  legeFs(on, { 'r.md': status('r', { sitzung: 'local_r', ampel: 'grün', fortschritt: '13/13', wartet_auf: 'nichts' }, STUNDE) })
  const ui = await starte($, clock)
  expect(await ui.find({ type: 'Text', text: '▸ Fertig (1)' })).toBeTruthy()
  await ui.unmount()
})

test('noch keine Statusdateien: Hinweis, wohin sie gehören', async ($, on) => {
  const clock = mock.clock(on)
  legeEngine(on)
  legeOrdner(on, {})
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.settle()
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: `Noch keine Sitzungen. Statusdateien werden erwartet als ${ORDNER}/<name>.md` })).toBeTruthy()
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
    titel: zeilen.flatMap(z => /^ *- (.+)$/.exec(z)?.[1] ?? []).sort(),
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
  on('tool.call', { tool: 'mcp__ccd_window__open_session_in' }, (_, e) => {
    rufe.push(e)
    return { result: 'ok' }
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.settle()
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'springe-local_kind' })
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
