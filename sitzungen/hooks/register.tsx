import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderChildren } from 'claude-code'

import type { Karte, Puls, Stand } from '../types'
import { appSitzungen, lesePuls, loescheZiel, meldePuls, merkePlan, merkeZiel, schliessePlan, selbst } from './live'
import { GRUPPEN, angaben, dauer, uebersicht } from './modell'
import type { Angabe, Eintrag, Gruppe, Uebersicht, Zeile } from './modell'
import { balken, fehlerKarte, kurzStand, parseStatus } from './parse'

const PANE = 'sitzungen'
const TITEL = 'Sitzungen'
const LEER: Stand = { ordner: '', geladen: 0, fehler: null, karten: [], app: null, puls: [] }
/** Hier liegen die Statusdateien, vom Projektordner aus. */
const UNTER = '/.analysis/sitzungen'

// Tag ändern, wenn sich die Form von Stand oder Karte ändert: ein früher
// gespeicherter Wert überlebt das Neuladen und wird dann verworfen.
const stand = atom({ plugin: 'sitzungen', key: 'stand' } as const, LEER, { shape: 'stand-3' })
const auf = atom({ plugin: 'sitzungen', key: 'auf' } as const, {} as Record<string, boolean>)

const FARBE = { rot: 'error', gelb: 'warning', gruen: 'success' } as const
const GRUPPENFARBE: Partial<Record<Gruppe, string>> = { problem: 'error', wartet: 'warning', laeuft: 'success' }
const GRAU = 'inactive'
const MAX_PUNKTE = 5
/** Auch ohne neue Angaben neu zeichnen, damit „aktiv vor 3 min“ weiterläuft. */
const ZEICHNE_MS = 60_000

/**
 * Ordner des Projekts: der fest eingestellte, sonst das Repo der Sitzung (bei einem Worktree
 * dessen Hauptordner), sonst der Ordner, in dem die Sitzung läuft.
 */
async function projektOrdner($: EngineInterface, fest: string): Promise<string> {
  const pfad = fest || (await $.session.repo().catch(() => null))?.root || (await $.session.root())
  return pfad.replace(/\\/g, '/').replace(/\/+$/, '')
}

type Fund = { name: string; pfad: string; mtimeMs: number }

async function statusdateien($: EngineInterface, ordner: string): Promise<Fund[]> {
  const eintraege = await $.fs.list(ordner)
  return eintraege
    .filter(d => d.kind === 'file' && /\.md$/i.test(d.name))
    .map(d => ({ name: d.name, pfad: `${ordner}/${d.name}`, mtimeMs: d.mtimeMs }))
}

/**
 * Alle Statusdateien des Projekts: die im Hauptordner und die, die Untersitzungen nur in ihrem
 * Worktree ablegen. Bei gleichem Namen zählt die neuere. Was im Unterordner archiv/ liegt, ist
 * abgelegt; eine Kopie im Worktree erscheint dann nur, wenn sie neuer ist.
 */
async function sammle($: EngineInterface, projekt: string): Promise<Fund[]> {
  const ordner = projekt + UNTER
  const worktrees = `${projekt}/.claude/worktrees`
  const keine = () => []
  const haupt = (await $.fs.exists(ordner)) ? await statusdateien($, ordner) : []
  const archiv = await statusdateien($, `${ordner}/archiv`).catch(keine)
  const baeume = (await $.fs.list(worktrees).catch(keine)).filter(d => d.kind === 'dir')
  const ausBaeumen = await Promise.all(
    baeume.map(d => statusdateien($, `${worktrees}/${d.name}${UNTER}`).catch(keine)),
  )
  const abgelegt = new Map(archiv.map(d => [d.name, d.mtimeMs]))
  const neueste = new Map(haupt.map(d => [d.name, d]))
  for (const d of ausBaeumen.flat()) {
    const bekannt = Math.max(abgelegt.get(d.name) ?? 0, neueste.get(d.name)?.mtimeMs ?? 0)
    if (d.mtimeMs > bekannt) neueste.set(d.name, d)
  }
  return [...neueste.values()]
}

/** Liest Statusdateien, Sitzungsliste und Selbstmeldungen neu; Fehler landen im Stand, nie als Absturz. */
async function lies($: EngineInterface, fest: string, hoechstensMs: number): Promise<Stand> {
  const jetzt = Date.now()
  let ordner = ''
  let karten: Karte[] = []
  let fehler: string | null = null
  try {
    const projekt = await projektOrdner($, fest)
    ordner = projekt + UNTER
    karten = await Promise.all(
      (await sammle($, projekt)).map(async d => {
        try {
          return parseStatus(d.name, await $.fs.read(d.pfad), d.mtimeMs)
        } catch (err) {
          return fehlerKarte(d.name, d.mtimeMs, `nicht lesbar: ${String(err)}`)
        }
      }),
    )
  } catch (err) {
    fehler = `Ordner nicht lesbar: ${String(err)}`
  }
  const gebraucht = karten.flatMap(k => [k.sitzung, k.eltern])
  const app = await appSitzungen($, gebraucht, hoechstensMs).catch(() => null)
  const puls = await lesePuls($).catch(() => [])
  const neu: Stand = { ordner, geladen: jetzt, fehler, karten, app, puls }
  const inhalt = (s: Stand) => JSON.stringify({ ...s, geladen: 0, puls: s.puls.map(p => ({ ...p, t: 0 })) })
  const alt = await read($, stand)
  if (jetzt - alt.geladen >= ZEICHNE_MS || inhalt(alt) !== inhalt(neu)) await update($, stand, () => neu)
  return neu
}

/**
 * Öffnet eine Sitzung in der geteilten Ansicht neben dieser (Werkzeug der Desktop-App).
 * Geht das nicht (andere Oberfläche, Sitzung archiviert, App fragt nach), sagt ein Toast, warum.
 */
async function springe($: EngineInterface, sitzung: string): Promise<void> {
  try {
    const antwort: unknown = await $.tool.call({
      tool: 'mcp__ccd_window__open_session_in',
      session_id: sitzung,
      target: 'split',
    } as never)
    const a = (antwort ?? {}) as { deny?: string; text?: string }
    if (a.deny) $.ui.toast(`Sitzung nicht geöffnet: ${a.deny.slice(0, 200)}`)
  } catch (err) {
    $.ui.toast(`Sitzung nicht geöffnet (${String(err).slice(0, 120)}). Über die Seitenleiste öffnen.`)
  }
}

let zustand: Puls['zustand'] = 'idle'
let laeuft: Promise<unknown> | null = null

/** Ein Durchgang; läuft schon einer, wird auf ihn gewartet statt doppelt zu lesen. */
function takt($: EngineInterface, fest: string, hoechstensMs: number): Promise<unknown> {
  laeuft ??= lies($, fest, hoechstensMs)
    .catch(() => undefined)
    .finally(() => {
      laeuft = null
    })
  return laeuft
}

function melde($: EngineInterface): Promise<void> {
  return meldePuls($, zustand).catch(() => undefined)
}

export const register: Register = (on, options) => {
  const fest = String(options.projekt ?? '').trim()
  const sekunden = Math.min(600, Math.max(10, Number(options.intervall) || 30))
  const hoechstens = sekunden * 1000 - 5000

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'sitzungen',
      description: 'Seitenbereich „Sitzungen“ öffnen: was läuft, was wartet, was fertig ist',
    })
    await $.tool.register({
      name: 'stand',
      description:
        'Stand aller Sitzungen dieses Projekts als Textliste, in der Reihenfolge des Seitenbereichs „Sitzungen“ ' +
        '(Problem, wartet auf Jens, läuft, offen, fertig): Statusdateien .analysis/sitzungen/*.md, abgeglichen mit ' +
        'der Sitzungsliste der App. Archivierte Sitzungen erscheinen nicht.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      isReadOnly: true,
    })
    $.clock.every(sekunden * 1000, async () => {
      if (zustand !== 'idle') await melde($)
      await takt($, fest, hoechstens)
    })
    void (async () => {
      await takt($, fest, hoechstens)
      // Von selbst öffnet sich der Bereich nur, wo es etwas zu zeigen gibt, und nicht in Untersitzungen.
      const s = await read($, stand)
      const ich = await selbst($)
      if (s.karten.length > 0 && !ich?.eltern) await $.ui.open({ id: PANE, title: TITEL })
    })().catch(() => undefined)

    return next(e)
  })

  on('session.state', async ($, e, next) => {
    zustand = e.status
    void (async () => {
      await melde($)
      await takt($, fest, 0)
    })().catch(() => undefined)
    return next(e)
  })

  // Ein Ziel bleibt über Pausen stehen (die Sitzung ruht auch, während sie auf einen Hintergrundlauf
  // wartet). Schreibt ein Mensch in die ruhende Sitzung etwas Neues, ist es erledigt.
  on('prompt.submit', async ($, e, next) => {
    const vonMensch = e.origin.kind === 'composer' || e.origin.kind === 'bridge' || e.origin.kind === 'sdk'
    const goal = /^\/goal\s+(.+)/s.exec(e.text)
    if (goal) await merkeZiel($, goal[1]!).catch(() => undefined)
    else if (vonMensch && zustand === 'idle' && !e.text.startsWith('/')) await loescheZiel($).catch(() => undefined)
    return next(e)
  })

  on('command.run', { command: 'goal' }, async ($, e, next) => {
    await merkeZiel($, e.args).catch(() => undefined)
    return next(e)
  })

  on('tool.call', { tool: 'mcp__ccd_turn__update_plan' }, async ($, e, next) => {
    const antwort = await next(e)
    if (e.agentId === undefined && antwort.deny === undefined && antwort.isError !== true) {
      await merkePlan($, e as Record<string, unknown>).catch(() => undefined)
      void melde($)
    }
    return antwort
  })

  on('tool.call', { tool: 'mcp__ccd_turn__wrap_up' }, async ($, e, next) => {
    const antwort = await next(e)
    if (e.agentId === undefined && antwort.deny === undefined) {
      await schliessePlan($).catch(() => undefined)
    }
    return antwort
  })

  on('command.run', { command: 'sitzungen' }, async $ => {
    await takt($, fest, 0)
    const { isPlaced } = await $.ui.open({ id: PANE, title: TITEL })
    const s = await read($, stand)

    return {
      text: isPlaced
        ? `Bereich „Sitzungen“ geöffnet (${s.karten.length} Statusdateien zu ${projektVon(s)}).`
        : textListe(s).join('\n'),
    }
  })

  on('tool.run', { tool: 'mcp__sitzungen__stand' }, async $ => {
    await takt($, fest, 0)
    const s = await read($, stand)
    const text = [`${s.karten.length} Statusdateien zu ${projektVon(s)}`, ...textListe(s)].join('\n')

    return { result: text }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const s = await read($, stand)
    const neuLaden = () => void takt($, fest, 0)

    if (e.surface === 'terminal') {
      const { Box, Text, Button } = $.ui.resolve(e)
      return (
        <Box flexDirection="column">
          {textListe(s).map(z => (
            <Text dimColor={z.startsWith('    ') || z.startsWith('(')}>{z}</Text>
          ))}
          <Button key="neu" plain label="neu laden" onPress={neuLaden} />
        </Box>
      )
    }

    const { Box, Text, Button } = $.ui.resolve(e)
    const jetzt = Date.now()
    const offen = await read($, auf)
    const u = uebersicht(s, projektVon(s), jetzt)
    const schalte = (key: string) => () => void update($, auf, a => ({ ...a, [key]: !a[key] }))

    if (e.props.placement === 'widget') {
      return (
        <Box flexDirection="column">
          {u.gruppen.problem.length > 0 && <Text color="error">{u.gruppen.problem.length} mit Problem</Text>}
          <Text color={u.warten > 0 ? 'warning' : undefined} dimColor={u.warten === 0}>
            {u.warten} {u.warten === 1 ? 'wartet' : 'warten'} auf dich
          </Text>
          <Text dimColor>
            {u.arbeiten} {u.arbeiten === 1 ? 'arbeitet' : 'arbeiten'}
          </Text>
        </Box>
      )
    }

    /** Titelzeile: Zustandspunkt und Titel (Knopf, der die Sitzung daneben öffnet), rechts x/y. */
    const titelZeile = (n: Eintrag) => {
      const inhalt = [
        <Text color={punktFarbe(n)}>{n.gruppe === 'laeuft' ? '◐' : '●'}</Text>,
        ' ',
        <Text weight="semibold">{n.titel}</Text>,
      ]
      const k = n.karte
      return (
        <Box flexDirection="row" justifyContent="space-between" gap={1}>
          {n.sitzung === '' ? (
            <Text>{inhalt}</Text>
          ) : (
            <Button key={`springe-${n.schluessel}`} plain onPress={() => void springe($, n.sitzung)}>
              {inhalt} <Text dimColor>↗</Text>
            </Button>
          )}
          {k !== null && k.x !== null && <Text dimColor>{`${k.x}/${k.y}`}</Text>}
        </Box>
      )
    }

    const ZEILEN = { wichtig: 3, normal: 2, leise: 2 } as const
    const angabe = (a: Angabe) => (
      <Text color={a.art === 'wichtig' ? 'warning' : undefined} dimColor={a.art === 'leise'} maxLines={ZEILEN[a.art]}>
        {a.text}
      </Text>
    )

    const punkte = (titel: string, liste: string[], color: string) =>
      liste.length > 0 && (
        <Box flexDirection="column">
          <Text weight="semibold" color={color}>
            {titel}
          </Text>
          {liste.slice(0, MAX_PUNKTE).map(p => (
            <Text maxLines={3}>
              <Text color={color}>•</Text> {p}
            </Text>
          ))}
          {liste.length > MAX_PUNKTE && <Text dimColor> … {liste.length - MAX_PUNKTE} weitere</Text>}
        </Box>
      )

    const details = (k: Karte) => (
      <Box flexDirection="column">
        <Text dimColor>
          {k.x !== null && k.y !== null ? `${balken(k.x, k.y).voll}${balken(k.x, k.y).leer} ${k.x}/${k.y} · ` : ''}
          Stand {kurzStand(k.stand, jetzt)}
        </Text>
        {k.wartetAuf !== '' && <Text>wartet auf: {k.wartetAuf}</Text>}
        {k.naechster !== '' && <Text>→ {k.naechster}</Text>}
        {punkte('Erfüllt', k.erfuellt, 'success')}
        {punkte('Offen', k.offen, 'warning')}
        {punkte('Probleme', k.probleme, 'error')}
      </Box>
    )

    const oben = hervorgehoben(u)
    const eintragEl = (n: Eintrag, unter: string | null): RenderChildren => {
      const key = `mehr-${n.schluessel}`
      const k = n.karte
      const hatDetails = k !== null && k.fehler === null
      const sichtbar = n.kinder.filter(c => !istStill(c))
      const still = n.kinder.length - sichtbar.length
      return (
        <Box key={`eintrag-${n.gruppe}-${n.schluessel}`} flexDirection="column">
          {titelZeile(n)}
          <Box flexDirection="column" paddingLeft={2}>
            {unter !== null && <Text dimColor>unter: {unter}</Text>}
            {angaben(n, jetzt, ms => dauer(jetzt, ms)).map(angabe)}
            {(k?.legende ?? []).slice(0, offen[key] ? 4 : 2).map(l => (
              <Text dimColor maxLines={2}>
                <Text weight="semibold">{l.kuerzel}</Text> = {l.text}
              </Text>
            ))}
            {hatDetails && (
              <Button key={key} plain onPress={schalte(key)}>
                <Text dimColor>{offen[key] ? '▾ weniger' : '▸ Details'}</Text>
              </Button>
            )}
            {hatDetails && offen[key] && details(k)}
            {sichtbar.length > 0 && (
              <Box flexDirection="column" gap={1} marginTop={1}>
                {sichtbar.map(c =>
                  oben.has(c.schluessel) ? (
                    <Text>
                      <Text color={punktFarbe(c)}>●</Text> {c.titel} <Text dimColor>· steht oben</Text>
                    </Text>
                  ) : (
                    eintragEl(c, null)
                  ),
                )}
              </Box>
            )}
            {still > 0 && (
              <Text dimColor>
                {still} {still === 1 ? 'Untersitzung' : 'Untersitzungen'} fertig oder ohne Neues
              </Text>
            )}
          </Box>
        </Box>
      )
    }

    const gruppeEl = (id: Gruppe, titel: string, istZu: boolean, zeilen: Zeile[]) => {
      if (zeilen.length === 0) return null
      const key = `gruppe-${id}`
      const zeigt = istZu ? offen[key] === true : true
      return (
        <Box key={key} flexDirection="column" gap={zeigt && !istZu ? 1 : 0}>
          {istZu ? (
            <Button key={`schalte-${id}`} plain onPress={schalte(key)}>
              <Text dimColor>
                {zeigt ? '▾' : '▸'} {titel} ({zeilen.length})
              </Text>
            </Button>
          ) : (
            <Text weight="semibold" color={GRUPPENFARBE[id]}>
              {titel}
            </Text>
          )}
          {zeigt && zeilen.map(z => (istZu ? titelZeile(z.eintrag) : eintragEl(z.eintrag, z.unter)))}
        </Box>
      )
    }

    const istLeer = GRUPPEN.every(g => u.gruppen[g.id].length === 0)
    return (
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="row" justifyContent="space-between" alignItems="center">
          <Text dimColor>{s.geladen === 0 ? 'wird gelesen …' : `${projektVon(s).split('/').pop()} · ${zaehler(u)}`}</Text>
          <Button key="neu" label="Neu laden" onPress={neuLaden} />
        </Box>
        {s.geladen > 0 && s.app === null && (
          <Text dimColor>Die App gibt keine Auskunft über Sitzungen. Gezeigt wird nur, was in den Statusdateien steht.</Text>
        )}
        {s.fehler !== null && <Text color="error">{s.fehler}</Text>}
        {s.geladen > 0 && s.fehler === null && istLeer && (
          <Text dimColor>Noch keine Sitzungen. Statusdateien werden erwartet als {s.ordner}/&lt;name&gt;.md</Text>
        )}
        {GRUPPEN.map(g => gruppeEl(g.id, g.titel, g.istZu, u.gruppen[g.id]))}
        {u.ausgeblendet > 0 && <Text dimColor>{u.ausgeblendet} Statusdateien archivierter Sitzungen ausgeblendet</Text>}
        {u.andere.arbeiten + u.andere.warten > 0 && (
          <Text dimColor>
            Andere Projekte: {u.andere.arbeiten} arbeiten, {u.andere.warten} warten auf dich
          </Text>
        )}
      </Box>
    )
  })
}

/** Untersitzung, die keine eigene Karte braucht: fertig oder ruhend, und unter ihr ebenso. */
function istStill(n: Eintrag): boolean {
  return (n.gruppe === 'fertig' || n.gruppe === 'ruht' || n.gruppe === 'unklar') && n.kinder.every(istStill)
}

function punktFarbe(n: Eintrag): string {
  if (n.gruppe === 'unklar' || n.gruppe === 'ruht') return GRAU
  if (n.karte?.ampel) return FARBE[n.karte.ampel]
  return n.gruppe === 'wartet' ? 'warning' : n.gruppe === 'problem' ? 'error' : GRAU
}

/** Der Projektordner, zu dem die gezeigten Statusdateien gehören. */
function projektVon(s: Stand): string {
  return s.ordner.slice(0, -UNTER.length)
}

/** Untersitzungen, die eine eigene Zeile weiter oben haben; im Baum steht dann nur ein Verweis. */
function hervorgehoben(u: Uebersicht): Set<string> {
  return new Set(GRUPPEN.flatMap(g => u.gruppen[g.id].filter(z => z.unter !== null).map(z => z.eintrag.schluessel)))
}

function zaehler(u: Uebersicht): string {
  return `${u.warten} ${u.warten === 1 ? 'wartet' : 'warten'} auf dich · ${u.arbeiten} ${u.arbeiten === 1 ? 'arbeitet' : 'arbeiten'}`
}

/** Dieselben Angaben als Textliste (Terminal, Werkzeug `stand`, /sitzungen ohne Bereich). */
function textListe(s: Stand): string[] {
  if (s.geladen === 0) return ['(wird gelesen …)']
  if (s.fehler !== null) return [`(${s.fehler})`]
  const jetzt = Date.now()
  const u = uebersicht(s, projektVon(s), jetzt)
  if (GRUPPEN.every(g => u.gruppen[g.id].length === 0)) return [`(keine Sitzungen, keine Statusdateien in ${s.ordner})`]
  const aus = [zaehler(u)]
  if (s.app === null) aus.push('(ohne Auskunft der App: nur Statusdateien)')
  const lege = (n: Eintrag, unter: string | null, tiefe: number) => {
    const ein = '  '.repeat(tiefe)
    const fs = n.karte && n.karte.x !== null ? ` ${n.karte.x}/${n.karte.y}` : ''
    aus.push(`${ein}- ${n.titel}${fs}${n.sitzung ? ` (${n.sitzung})` : ''}${unter ? ` · unter: ${unter}` : ''}`)
    if (n.gruppe === 'fertig' || n.gruppe === 'unklar' || n.gruppe === 'ruht') return
    for (const a of angaben(n, jetzt, ms => dauer(jetzt, ms))) aus.push(`${ein}    ${a.text}`)
    for (const l of n.karte?.legende ?? []) aus.push(`${ein}    ${l.kuerzel} = ${l.text}`)
  }
  const oben = hervorgehoben(u)
  const baum = (n: Eintrag, unter: string | null, tiefe: number) => {
    lege(n, unter, tiefe)
    for (const k of n.kinder) {
      if (oben.has(k.schluessel)) aus.push(`${'  '.repeat(tiefe + 1)}- ${k.titel} · steht oben`)
      else baum(k, null, tiefe + 1)
    }
  }
  for (const g of GRUPPEN) {
    if (u.gruppen[g.id].length === 0) continue
    aus.push(`${g.titel} (${u.gruppen[g.id].length})`)
    for (const z of u.gruppen[g.id]) baum(z.eintrag, z.unter, 0)
  }
  if (u.ausgeblendet > 0) aus.push(`(${u.ausgeblendet} Statusdateien archivierter Sitzungen ausgeblendet)`)
  return aus
}
