import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { AppSitzung, Aufgabe, Puls } from '../types'

const aufgaben = atom({ plugin: 'sitzungen', key: 'aufgaben' } as const, [] as Aufgabe[])
const ziel = atom({ plugin: 'sitzungen', key: 'ziel' } as const, null as { text: string; seit: number } | null)

/** Mehr Zeilen je Abfrage sprengen die Längengrenze für Werkzeugantworten. */
const MAX_LISTE = 50
/** Einzeln nachgeschlagen wird, was in der Liste fehlt: meist archiviert, das ändert sich selten. */
const EINZELN_GILT_MS = 10 * 60_000
const MAX_EINZELN = 10
/** Meldungen beendeter Sitzungen verschwinden nach einem Tag aus dem Speicher. */
const PULS_WEG_MS = 24 * 60 * 60_000

type Roh = Record<string, unknown>
const text = (x: unknown) => (typeof x === 'string' ? x : '')

/** Ruft ein Werkzeug der App auf und liest seine JSON-Antwort; wirft, wenn es keine gibt. */
async function frage($: EngineInterface, werkzeug: string, eingabe: Roh): Promise<unknown> {
  const a = (await $.tool.call({ tool: `mcp__ccd_session_mgmt__${werkzeug}`, ...eingabe } as never)) as Roh
  if (text(a.deny)) throw new Error(text(a.deny))
  const bloecke = Array.isArray(a.result) ? (a.result as Roh[]).map(b => text(b.text)).join('') : text(a.result)
  const antwort = text(a.text) || bloecke
  const anfang = antwort.search(/[[{]/)
  if (a.isError === true || anfang < 0) throw new Error(antwort.slice(0, 200) || 'keine Antwort')
  return JSON.parse(antwort.slice(anfang, Math.max(antwort.lastIndexOf(']'), antwort.lastIndexOf('}')) + 1))
}

const ZUSTAND: Record<string, AppSitzung['zustand']> = {
  working: 'arbeitet',
  needs_input: 'wartet',
  unread: 'ungelesen',
  failed: 'fehler',
}

function ausApp(r: Roh): AppSitzung {
  const startete = r.detached === true ? '' : text(r.parentSessionId)
  return {
    id: text(r.sessionId),
    titel: text(r.title) || text(r.sessionId),
    name: text(r.name),
    zustand: ZUSTAND[text(r.state)] ?? (r.isRunning === true ? 'arbeitet' : 'ruht'),
    istWeg: r.isArchived === true,
    eltern: text(r.nestedUnder) || text(r.startedBy) || startete,
    ordner: text(r.cwd),
    aktivMs: Date.parse(text(r.lastActivityAt)) || 0,
  }
}

let eigene: AppSitzung | null = null

/** Die eigene Sitzung laut App; null außerhalb der Desktop-App. */
export async function selbst($: EngineInterface): Promise<AppSitzung | null> {
  try {
    eigene = ausApp((await frage($, 'get_session', { session_id: 'self' })) as Roh)
  } catch {
    // Beim nächsten Mal wieder versuchen; bis dahin gilt die letzte Antwort.
  }
  return eigene
}

type Gemerkt = { t: number; liste: AppSitzung[] }
type Einzeln = Record<string, { t: number; sitzung: AppSitzung }>

/**
 * Sitzungsliste der App, über den gemeinsamen Speicher geteilt: von mehreren offenen Sitzungen
 * fragt je Abschnitt nur eine. `gebraucht` sind Sitzungen aus Statusdateien; fehlen sie in der
 * Liste, werden sie einzeln nachgeschlagen, denn die Liste nennt keine archivierten.
 */
export async function appSitzungen($: EngineInterface, gebraucht: readonly string[], hoechstensMs: number): Promise<AppSitzung[] | null> {
  const jetzt = Date.now()
  let gemerkt = (await $.store.get('app')) as Gemerkt | undefined
  if (!gemerkt || jetzt - gemerkt.t > hoechstensMs) {
    try {
      const liste = ((await frage($, 'list_sessions', { limit: MAX_LISTE })) as Roh[]).map(ausApp)
      // Die Liste lässt die fragende Sitzung aus.
      const ich = await selbst($)
      gemerkt = { t: jetzt, liste: ich ? [ich, ...liste.filter(a => a.id !== ich.id)] : liste }
      await $.store.set('app', gemerkt)
    } catch {
      if (!gemerkt || jetzt - gemerkt.t > 5 * 60_000) return null
    }
  }

  const da = new Set(gemerkt.liste.map(a => a.id))
  const einzeln = { ...(((await $.store.get('einzeln')) as Einzeln | undefined) ?? {}) }
  const fehlend = [...new Set(gebraucht)].filter(id => id.startsWith('local_') && !da.has(id))
  const offen = fehlend.filter(id => jetzt - (einzeln[id]?.t ?? 0) > EINZELN_GILT_MS).slice(0, MAX_EINZELN)
  for (const id of offen) {
    try {
      einzeln[id] = { t: jetzt, sitzung: ausApp((await frage($, 'get_session', { session_id: id })) as Roh) }
    } catch (err) {
      // Nur eine ausdrücklich unbekannte Sitzung gilt als gelöscht, kein anderer Fehler.
      if (!/not found|no session|unknown session|does not exist/i.test(String(err))) continue
      einzeln[id] = {
        t: jetzt,
        sitzung: { id, titel: id, name: '', zustand: 'ruht', istWeg: true, eltern: '', ordner: '', aktivMs: 0 },
      }
    }
  }
  if (offen.length > 0) await $.store.set('einzeln', einzeln)
  return [...gemerkt.liste, ...fehlend.flatMap(id => (einzeln[id] ? [einzeln[id].sitzung] : []))]
}

/** Selbstmeldungen aller Sitzungen; räumt dabei alte weg. */
export async function lesePuls($: EngineInterface): Promise<Puls[]> {
  const jetzt = Date.now()
  const aus: Puls[] = []
  for (const key of (await $.store.keys()).filter(k => k.startsWith('puls:'))) {
    const p = (await $.store.get(key)) as Puls | undefined
    if (!p) continue
    if (jetzt - p.t > PULS_WEG_MS) await $.store.delete(key)
    else aus.push(p)
  }
  return aus
}

/** Meldet, was diese Sitzung gerade tut. Eine ruhende meldet sich einmal ab und schweigt dann. */
export async function meldePuls($: EngineInterface, zustand: Puls['zustand']): Promise<void> {
  const ich = eigene ?? (await selbst($))
  if (ich === null) return
  const liste = await read($, aufgaben)
  const nr = liste.findIndex(a => a.status === 'in_progress')
  const agenten = (await $.agent.list().catch(() => [])).filter(a => a.status === 'running' || a.status === 'pending')
  const puls: Puls = {
    id: ich.id,
    t: Date.now(),
    zustand,
    ziel: await read($, ziel),
    aufgabe: nr < 0 ? null : { text: liste[nr]!.text, nr: nr + 1, von: liste.length },
    agenten: agenten.map(a => a.description.replace(/\s+/g, ' ').slice(0, 60)),
  }
  await $.store.set(`puls:${ich.id}`, puls)
}

/** Aufgabenliste nach einem Aufruf von `update_plan` (Desktop-App). */
export function nachPlan(alt: readonly Aufgabe[], e: Roh): Aufgabe[] {
  if (Array.isArray(e.items)) {
    return (e.items as Roh[]).map(i => ({ text: text(i.content), status: (text(i.status) || 'pending') as Aufgabe['status'] }))
  }
  const neu = alt.map(a => ({ ...a }))
  const laufend = neu.findIndex(a => a.status === 'in_progress')
  if (e.advance === true) {
    if (laufend >= 0) neu[laufend]!.status = 'completed'
    const naechste = neu.find(a => a.status === 'pending')
    if (naechste) naechste.status = 'in_progress'
  }
  for (const n of Array.isArray(e.done) ? (e.done as number[]) : []) if (neu[n - 1]) neu[n - 1]!.status = 'completed'
  const start = typeof e.start === 'number' ? neu[e.start - 1] : undefined
  if (start) {
    for (const a of neu) if (a.status === 'in_progress') a.status = 'pending'
    start.status = 'in_progress'
  }
  return neu
}

/** Merkt sich das Ziel aus `/goal <Text>`; `/goal clear` löscht es, `/goal` allein zeigt es nur. */
export async function merkeZiel($: EngineInterface, args: string): Promise<void> {
  const t = args.replace(/\s+/g, ' ').trim()
  if (t === '') return
  const istEnde = /^(clear|stop|off|reset|none|cancel)$/i.test(t)
  const jetzt = await $.clock.now()
  await update($, ziel, () => (istEnde ? null : { text: t.slice(0, 160), seit: jetzt }))
}

export async function loescheZiel($: EngineInterface): Promise<void> {
  // Ein eben gesetztes Ziel bleibt: sein Text kann gleich danach selbst als Eingabe ankommen.
  const jetzt = await $.clock.now()
  await update($, ziel, z => (z !== null && jetzt - z.seit < 10_000 ? z : null))
}

export async function merkePlan($: EngineInterface, e: Roh): Promise<void> {
  await update($, aufgaben, alt => nachPlan(alt, e))
}

/** `wrap_up` hakt in der App alle Schritte ab. */
export async function schliessePlan($: EngineInterface): Promise<void> {
  await update($, aufgaben, alt => alt.map((a): Aufgabe => ({ ...a, status: 'completed' })))
}
