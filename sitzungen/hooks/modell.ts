import type { AppSitzung, Karte, Puls, Stand } from '../types'
import { istFertig } from './parse'

/** So lange gilt die Selbstmeldung einer Sitzung. */
export const PULS_GILT_MS = 3 * 60_000
/** Ab hier ohne Zuordnung zu einer Sitzung gilt eine Statusdatei als liegen geblieben. */
const LIEGT_MS = 24 * 60 * 60_000
/** So viel darf die Sitzung nach ihrem Stand noch tun, ohne dass der Hinweis erscheint. */
const VERALTET_MS = 30 * 60_000

export type Gruppe = 'problem' | 'wartet' | 'laeuft' | 'offen' | 'fertig' | 'unklar' | 'ruht'

/** Reihenfolge im Bereich; ab „fertig“ zugeklappt. */
export const GRUPPEN: readonly { id: Gruppe; titel: string; istZu: boolean }[] = [
  { id: 'problem', titel: 'Problem', istZu: false },
  { id: 'wartet', titel: 'Wartet auf dich', istZu: false },
  { id: 'laeuft', titel: 'Läuft', istZu: false },
  { id: 'offen', titel: 'Offen', istZu: false },
  { id: 'fertig', titel: 'Fertig', istZu: true },
  { id: 'unklar', titel: 'Alt, keiner Sitzung zugeordnet', istZu: true },
  { id: 'ruht', titel: 'Ruht, ohne Statusdatei', istZu: true },
]

export type Eintrag = {
  /** Eindeutig und gleichbleibend: Sitzungs-ID, sonst Dateiname. */
  schluessel: string
  sitzung: string
  titel: string
  karte: Karte | null
  app: AppSitzung | null
  puls: Puls | null
  gruppe: Gruppe
  /** Letzte bekannte Regung: Aktivität laut App, sonst Stand der Datei. */
  zuletztMs: number
  /** Die Sitzung hat nach dem Stand ihrer Datei noch deutlich weitergearbeitet. */
  istVeraltet: boolean
  kinder: Eintrag[]
}

export type Zeile = {
  eintrag: Eintrag
  /** Titel der Elternsitzung, wenn der Eintrag aus deren Baum hervorgehoben ist. */
  unter: string | null
}

export type Uebersicht = {
  gruppen: Record<Gruppe, Zeile[]>
  arbeiten: number
  warten: number
  /** Statusdateien archivierter oder gelöschter Sitzungen. */
  ausgeblendet: number
  andere: { arbeiten: number; warten: number }
}

function wartetAufJens(k: Karte | null): boolean {
  return k !== null && k.ampel !== 'gruen' && /\bjens\b/i.test(k.wartetAuf)
}

const glatt = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()

export function liegtIn(ordner: string, projekt: string): boolean {
  return `${glatt(ordner)}/`.startsWith(`${glatt(projekt)}/`)
}

function gruppeVon(k: Karte | null, a: AppSitzung | null, p: Puls | null, kenntApp: boolean, jetzt: number): Gruppe {
  if (a?.zustand === 'wartet' || p?.zustand === 'waiting') return 'wartet'
  if (k?.ampel === 'rot' || a?.zustand === 'fehler') return 'problem'
  if (a?.zustand === 'arbeitet' || p?.zustand === 'busy') return 'laeuft'
  if (k === null) return 'ruht'
  if (kenntApp && a === null && jetzt - k.standMs > LIEGT_MS) return 'unklar'
  if (wartetAufJens(k)) return 'wartet'
  if (istFertig(k)) return 'fertig'
  return 'offen'
}

/** Die Sitzung zu einer Statusdatei: über die ID, sonst über den Kurznamen der startenden Sitzung. */
function appZu(k: Karte, app: readonly AppSitzung[]): AppSitzung | null {
  if (k.sitzung.startsWith('local_')) return app.find(a => a.id === k.sitzung) ?? null
  const gleich = app.filter(a => a.name !== '' && a.name === k.name)
  return gleich.length === 1 ? gleich[0]! : null
}

/** Führt Statusdateien, Sitzungsliste der App und Selbstmeldungen zu einer geordneten Übersicht zusammen. */
export function uebersicht(s: Stand, projekt: string, jetzt: number): Uebersicht {
  const app = s.app ?? []
  const puls = new Map(s.puls.filter(p => jetzt - p.t <= PULS_GILT_MS).map(p => [p.id, p]))
  const eintraege = new Map<string, Eintrag>()
  let ausgeblendet = 0

  const lege = (k: Karte | null, a: AppSitzung | null) => {
    const sitzung = a?.id ?? (k?.sitzung.startsWith('local_') ? k.sitzung : '')
    const schluessel = sitzung || k!.datei
    const alt = eintraege.get(schluessel)
    // Zwei Dateien zu einer Sitzung: die neuere zählt.
    if (alt && (k === null || (alt.karte !== null && alt.karte.standMs >= k.standMs))) return
    const p = puls.get(sitzung) ?? null
    eintraege.set(schluessel, {
      schluessel,
      sitzung,
      titel: k && k.fehler === null ? k.titel : (a?.titel ?? k!.titel),
      karte: k,
      app: a,
      puls: p,
      gruppe: gruppeVon(k, a, p, s.app !== null, jetzt),
      zuletztMs: Math.max(a?.aktivMs ?? 0, k?.standMs ?? 0),
      istVeraltet: k !== null && a !== null && a.aktivMs - k.standMs > VERALTET_MS,
      kinder: [],
    })
  }

  for (const k of s.karten) {
    const a = appZu(k, app)
    if (a?.istWeg) ausgeblendet += 1
    else lege(k, a)
  }
  const imProjekt = app.filter(a => !a.istWeg && liegtIn(a.ordner, projekt))
  for (const a of imProjekt) if (!eintraege.has(a.id)) lege(null, a)

  // Untersitzungen unter ihre Elternsitzung; ein Kreis aus Verweisen bleibt oben stehen.
  const elternVon = (e: Eintrag) => eintraege.get(e.app?.eltern || e.karte?.eltern || '')
  const wurzeln: Eintrag[] = []
  for (const e of eintraege.values()) {
    const gesehen = new Set([e])
    let v = elternVon(e)
    while (v && !gesehen.has(v)) {
      gesehen.add(v)
      v = elternVon(v)
    }
    const eltern = elternVon(e)
    if (eltern && v === undefined) eltern.kinder.push(e)
    else wurzeln.push(e)
  }

  const rang = (e: Eintrag) => GRUPPEN.findIndex(g => g.id === e.gruppe)
  const nachRang = (a: Eintrag, b: Eintrag) => rang(a) - rang(b) || b.zuletztMs - a.zuletztMs || a.titel.localeCompare(b.titel)
  const gruppen = Object.fromEntries(GRUPPEN.map(g => [g.id, [] as Zeile[]])) as unknown as Record<Gruppe, Zeile[]>
  const nachkommen = (e: Eintrag): Eintrag[] => e.kinder.flatMap(k => [k, ...nachkommen(k)])

  for (const w of wurzeln) {
    const unten = nachkommen(w)
    for (const e of [w, ...unten]) e.kinder.sort(nachRang)
    // Eine ruhende Elternsitzung rückt mit nach oben, solange unter ihr gearbeitet wird.
    const traegt = unten.some(e => e.gruppe === 'laeuft') && rang(w) > GRUPPEN.findIndex(g => g.id === 'laeuft')
    const g: Gruppe = traegt ? 'laeuft' : w.gruppe
    gruppen[g].push({ eintrag: w, unter: null })
    const titelVon = (e: Eintrag) => elternVon(e)?.titel ?? w.titel
    for (const e of unten) {
      if ((e.gruppe === 'wartet' || e.gruppe === 'problem') && e.gruppe !== g) gruppen[e.gruppe].push({ eintrag: e, unter: titelVon(e) })
    }
  }
  for (const g of GRUPPEN) gruppen[g.id].sort((a, b) => b.eintrag.zuletztMs - a.eintrag.zuletztMs || a.eintrag.titel.localeCompare(b.eintrag.titel))

  const alle = [...eintraege.values()]
  const fremd = app.filter(a => !a.istWeg && !liegtIn(a.ordner, projekt) && !eintraege.has(a.id))
  return {
    gruppen,
    arbeiten: alle.filter(e => e.gruppe === 'laeuft').length,
    warten: alle.filter(e => e.gruppe === 'wartet').length,
    ausgeblendet,
    andere: {
      arbeiten: fremd.filter(a => a.zustand === 'arbeitet').length,
      warten: fremd.filter(a => a.zustand === 'wartet').length,
    },
  }
}

export type Angabe = { text: string; art: 'wichtig' | 'normal' | 'leise' }

/** Die zwei bis vier Zeilen unter dem Titel: was jetzt zählt, je nach Lage der Sitzung. */
export function angaben(e: Eintrag, jetzt: number, seit: (ms: number) => string): Angabe[] {
  const aus: Angabe[] = []
  const { karte: k, app: a, puls: p } = e
  if (k !== null && k.fehler !== null) aus.push({ text: `${k.datei}: ${k.fehler}`, art: 'wichtig' })
  if (e.gruppe === 'laeuft') {
    if (p?.ziel) aus.push({ text: `Ziel: ${p.ziel.text} · seit ${seit(p.ziel.seit)}`, art: 'normal' })
    if (p?.aufgabe) aus.push({ text: `Jetzt: ${p.aufgabe.text} (${p.aufgabe.nr}/${p.aufgabe.von})`, art: 'normal' })
    else if (k?.naechster && !e.istVeraltet) aus.push({ text: `→ ${k.naechster}`, art: 'normal' })
    const teile: string[] = []
    if (p && p.agenten.length > 0) teile.push(`${p.agenten.length} ${p.agenten.length === 1 ? 'Unteragent' : 'Unteragenten'}: ${p.agenten.join(', ')}`)
    if (e.zuletztMs > 0) teile.push(jetzt - e.zuletztMs < 60_000 ? 'gerade aktiv' : `aktiv vor ${seit(e.zuletztMs)}`)
    if (teile.length) aus.push({ text: teile.join(' · '), art: 'leise' })
  } else {
    if (e.gruppe === 'problem') {
      if (k?.probleme[0]) aus.push({ text: k.probleme[0], art: 'wichtig' })
      if (a?.zustand === 'fehler') aus.push({ text: 'Die Sitzung ist mit einem Fehler stehen geblieben', art: 'wichtig' })
    }
    if (e.gruppe === 'wartet' && (a?.zustand === 'wartet' || p?.zustand === 'waiting')) {
      aus.push({ text: 'Die Sitzung wartet auf deine Eingabe', art: 'wichtig' })
    }
    if (k?.naechster && e.gruppe !== 'fertig') aus.push({ text: `→ ${k.naechster}`, art: 'normal' })
    if (k?.wartetAuf && !wartetAufJens(k) && e.gruppe !== 'fertig') aus.push({ text: `wartet auf: ${k.wartetAuf}`, art: 'normal' })
    if (e.zuletztMs > 0) aus.push({ text: jetzt - e.zuletztMs < 60_000 ? 'gerade noch aktiv' : `zuletzt aktiv vor ${seit(e.zuletztMs)}`, art: 'leise' })
  }
  if (e.istVeraltet && k) aus.push({ text: `Statusdatei vor ${seit(k.standMs)} geschrieben, seither weitergearbeitet`, art: 'leise' })
  if (k === null) aus.push({ text: 'noch keine Statusdatei', art: 'leise' })
  if (k && k.hinweise.length > 0) aus.push({ text: `Hinweis zu ${k.datei}: ${k.hinweise.join('; ')}`, art: 'leise' })
  return aus
}

/** „5 min“, „3 h“, „2 Tagen“: passt hinter „vor“ und „seit“. */
export function dauer(jetzt: number, ms: number): string {
  const min = Math.max(1, Math.round((jetzt - ms) / 60000))
  if (min < 60) return `${min} min`
  const h = Math.round(min / 60)
  return h < 48 ? `${h} h` : `${Math.round(h / 24)} Tagen`
}
