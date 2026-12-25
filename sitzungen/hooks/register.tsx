import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderChildren } from 'claude-code'

import type { Karte, Stand } from '../types'
import { alter, alleTeilziele, balken, baum, fehlerKarte, istFertig, kurzStand, ordne, parseStatus } from './parse'
import type { Knoten } from './parse'

const PANE = 'sitzungen'
const TITEL = 'Sitzungen'
const LEER: Stand = { ordner: '', geladen: 0, fehler: null, karten: [] }
/** Hier liegen die Statusdateien, vom Projektordner aus. */
const UNTER = '/.analysis/sitzungen'

// Tag ändern, wenn sich die Form von Stand oder Karte ändert: ein früher
// gespeicherter Wert überlebt das Neuladen und wird dann verworfen.
const stand = atom({ plugin: 'sitzungen', key: 'stand' } as const, LEER, { shape: 'stand-2' })

const FARBE = { rot: 'error', gelb: 'warning', gruen: 'success' } as const
const WORT = { rot: 'rot', gelb: 'gelb', gruen: 'grün' } as const
const GRAU = 'inactive'
const MAX_PUNKTE = 3

function farbe(k: Karte): string {
  if (k.istAlt || k.ampel === null) return GRAU
  return FARBE[k.ampel]
}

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

/** Liest alle Statusdateien des Projekts neu; Fehler landen im Stand, nie als Absturz. */
async function lies($: EngineInterface, fest: string): Promise<void> {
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
          const text = await $.fs.read(d.pfad)
          return parseStatus(d.name, text, d.mtimeMs, jetzt)
        } catch (err) {
          return fehlerKarte(d.name, d.mtimeMs, jetzt, `nicht lesbar: ${String(err)}`)
        }
      }),
    )
  } catch (err) {
    fehler = `Ordner nicht lesbar: ${String(err)}`
  }
  await update($, stand, () => ({ ordner, geladen: jetzt, fehler, karten }))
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

export const register: Register = (on, options) => {
  const fest = String(options.projekt ?? '').trim()
  const sekunden = Math.min(600, Math.max(10, Number(options.intervall) || 30))

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'sitzungen',
      description: 'Seitenbereich „Sitzungen“ öffnen: Stand aller Sitzungen aus .analysis/sitzungen',
    })
    await $.tool.register({
      name: 'stand',
      description:
        'Stand aller Sitzungen aus den Statusdateien .analysis/sitzungen/*.md als Textliste, ' +
        'in der Reihenfolge des Seitenbereichs „Sitzungen“ (rot, gelb mit wartet auf Jens, gelb, grün).',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      isReadOnly: true,
    })
    void lies($, fest).catch(() => undefined)
    $.clock.every(sekunden * 1000, () => lies($, fest).catch(() => undefined))
    void $.ui.open({ id: PANE, title: TITEL })

    return next(e)
  })

  on('command.run', { command: 'sitzungen' }, async $ => {
    await lies($, fest).catch(() => undefined)
    const { isPlaced } = await $.ui.open({ id: PANE, title: TITEL })
    const s = await read($, stand)

    return {
      text: isPlaced
        ? `Bereich „Sitzungen“ geöffnet (${s.karten.length} Statusdateien zu ${projektVon(s)}).`
        : textListe(s).join('\n'),
    }
  })

  on('tool.run', { tool: 'mcp__sitzungen__stand' }, async $ => {
    await lies($, fest).catch(() => undefined)
    const s = await read($, stand)
    const text = [`${s.karten.length} Statusdateien zu ${projektVon(s)}`, ...textListe(s)].join('\n')

    return { result: text }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const s = await read($, stand)
    const neuLaden = () => void lies($, fest).catch(() => undefined)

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

    /** Ein Abschnitt als Stichpunkte: Überschrift in ihrer Farbe, Punkte je eine Zeile. */
    const punkte = (titel: string, liste: string[], k: Karte, color?: string) => {
      if (liste.length === 0) return null
      const gezeigt = liste.slice(0, MAX_PUNKTE)
      const rest = liste.length - gezeigt.length
      return (
        <Box flexDirection="column">
          <Text weight="semibold" color={k.istAlt ? GRAU : color} dimColor={k.istAlt}>
            {titel}
          </Text>
          {gezeigt.map(p => (
            <Text dimColor={k.istAlt} maxLines={3}>
              <Text color={k.istAlt ? GRAU : color}>•</Text> {p}
            </Text>
          ))}
          {rest > 0 && <Text dimColor>  … {rest} weitere</Text>}
        </Box>
      )
    }

    /** Kopf der Karte: Ampelpunkt und Titel; mit Sitzungs-ID ein Knopf, der die Sitzung daneben öffnet. */
    const titelZeile = (k: Karte) => {
      const inhalt = [
        <Text color={farbe(k)}>●</Text>,
        ' ',
        <Text weight="semibold" dimColor={k.istAlt}>
          {k.titel}
        </Text>,
      ]
      if (!k.sitzung.startsWith('local_')) return <Text>{inhalt}</Text>
      return (
        <Button
          key={`springe-${k.datei}`}
          plain
          onPress={() => void springe($, k.sitzung)}
        >
          {inhalt}
          {' '}
          <Text dimColor>↗</Text>
        </Button>
      )
    }

    /** Eine Zeile: Balken x/y · Stand · fertig · Alter, wenn über 24 h. */
    const standZeile = (k: Karte) => {
      const teile: RenderChildren[] = []
      if (k.x !== null && k.y !== null) {
        const b = balken(k.x, k.y)
        teile.push(
          <Text color={farbe(k)}>{b.voll}</Text>,
          <Text dimColor>{b.leer}</Text>,
          ` ${k.x}/${k.y} · `,
        )
      }
      teile.push(<Text dimColor>{kurzStand(k.stand, jetzt)}</Text>)
      if (istFertig(k)) teile.push(<Text color={k.istAlt ? GRAU : 'success'}> · ✓ fertig</Text>)
      else if (alleTeilziele(k)) teile.push(<Text dimColor> · Teilziele erledigt, Abschluss offen</Text>)
      if (k.istAlt) teile.push(<Text dimColor> · unverändert seit {alter(jetzt, k.mtimeMs).replace('vor ', '')}</Text>)
      return <Text>{teile}</Text>
    }

    const karteEl = (n: Knoten, tiefe: number): RenderChildren => {
      const k = n.karte
      const wartetJens = /\bjens\b/i.test(k.wartetAuf) && !k.istAlt
      return (
        <Box
          key={`karte-${k.datei}`}
          flexDirection="column"
          borderStyle="round"
          borderColor={farbe(k)}
          borderDimColor={tiefe > 0}
          paddingX={1}
        >
          {titelZeile(k)}
          {k.fehler !== null ? (
            <Text color="error">
              {k.datei}: {k.fehler}
            </Text>
          ) : (
            <Box flexDirection="column">
              {standZeile(k)}
              {k.wartetAuf !== '' && (
                <Text color={wartetJens ? 'warning' : undefined} dimColor={!wartetJens}>
                  ⏳ {k.wartetAuf}
                </Text>
              )}
              {k.naechster !== '' && <Text>→ {k.naechster}</Text>}
              {(k.legende ?? []).map(l => (
                <Text dimColor maxLines={2}>
                  {'   '}
                  <Text weight="semibold">{l.kuerzel}</Text> = {l.text}
                </Text>
              ))}
              {punkte('Erfüllt', k.erfuellt, k, 'success')}
              {punkte('Offen', k.offen, k, 'warning')}
              {punkte('Probleme', k.probleme, k, 'error')}
              {k.hinweise.length > 0 && (
                <Text color="warning">
                  Hinweis zu {k.datei}: {k.hinweise.join('; ')}
                </Text>
              )}
            </Box>
          )}
          {n.kinder.length > 0 && (
            <Box flexDirection="column" marginTop={1} gap={1}>
              <Text dimColor>
                ┗ {n.kinder.length} {n.kinder.length === 1 ? 'Untersitzung' : 'Untersitzungen'}
              </Text>
              {n.kinder.map(kind => karteEl(kind, tiefe + 1))}
            </Box>
          )}
        </Box>
      )
    }

    if (e.props.placement === 'widget') {
      const zahl = (a: Karte['ampel']) => s.karten.filter(k => k.ampel === a && !k.istAlt).length
      const wartet = s.karten.filter(k => /\bjens\b/i.test(k.wartetAuf) && k.ampel !== 'gruen').length
      return (
        <Box flexDirection="column">
          <Text>
            <Text color="error">● {zahl('rot')}</Text> <Text color="warning">● {zahl('gelb')}</Text>{' '}
            <Text color="success">● {zahl('gruen')}</Text>
          </Text>
          {wartet > 0 && <Text color="warning">{wartet} warten auf Jens</Text>}
        </Box>
      )
    }

    const kopf = (
      <Box flexDirection="row" justifyContent="space-between" alignItems="center">
        <Text dimColor>
          {s.geladen === 0
            ? 'wird gelesen …'
            : `${projektVon(s).split('/').pop()} · ${s.karten.length} Sitzungen · gelesen ${alter(Date.now(), s.geladen)}`}
        </Text>
        <Button key="neu" label="Neu laden" onPress={neuLaden} />
      </Box>
    )

    if (s.fehler !== null || (s.geladen > 0 && s.karten.length === 0)) {
      return (
        <Box flexDirection="column" gap={1}>
          {kopf}
          <Text dimColor>
            {s.fehler ?? 'Noch keine Statusdateien.'} Erwartet: {s.ordner}/&lt;name&gt;.md
          </Text>
        </Box>
      )
    }

    return (
      <Box flexDirection="column" gap={1}>
        {kopf}
        {baum(s.karten).map(n => karteEl(n, 0))}
      </Box>
    )
  })
}

/** Der Projektordner, zu dem die gezeigten Statusdateien gehören. */
function projektVon(s: Stand): string {
  return s.ordner.slice(0, -UNTER.length)
}

/** Dieselben Angaben als Textliste (Terminal, und Antwort von /sitzungen ohne Bereich). */
function textListe(s: Stand): string[] {
  if (s.geladen === 0) return ['(wird gelesen …)']
  if (s.fehler !== null) return [`(${s.fehler})`]
  if (s.karten.length === 0) return [`(keine Statusdateien in ${s.ordner})`]
  const jetzt = Date.now()
  const aus: string[] = []
  for (const { karte: k, tiefe } of ordne(s.karten)) {
    const ein = '  '.repeat(tiefe)
    const ampel = k.istAlt ? 'alt' : k.ampel ? WORT[k.ampel] : '?'
    const fs = k.x !== null ? ` ${k.x}/${k.y}` : ''
    const fertig =
      k.fehler !== null ? '' : istFertig(k) ? ' · ✓ fertig' : alleTeilziele(k) ? ' · Teilziele erledigt, Abschluss offen' : ''
    aus.push(`${ein}[${ampel}] ${k.titel}${fs} · ${kurzStand(k.stand, jetzt)}${fertig}`)
    if (k.fehler !== null) {
      aus.push(`${ein}    Fehler: ${k.fehler}`)
      continue
    }
    if (k.wartetAuf) aus.push(`${ein}    wartet auf: ${k.wartetAuf}`)
    if (k.naechster) aus.push(`${ein}    → ${k.naechster}`)
    for (const l of k.legende ?? []) aus.push(`${ein}       ${l.kuerzel} = ${l.text}`)
    if (k.probleme.length) aus.push(`${ein}    Probleme: ${k.probleme.slice(0, MAX_PUNKTE).join(' · ')}`)
    if (k.hinweise.length) aus.push(`${ein}    Hinweis: ${k.hinweise.join('; ')}`)
    if (k.istAlt) aus.push(`${ein}    Datei ${alter(jetzt, k.mtimeMs)} geändert`)
  }
  return aus
}
