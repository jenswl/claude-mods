import type { Ampel, Karte } from '../types'

export const TAG_MS = 24 * 60 * 60 * 1000

const AMPELN: readonly Ampel[] = ['gruen', 'gelb', 'rot']
const PFLICHT = ['name', 'titel', 'ampel', 'stand'] as const

/** Leere Karte für eine Datei, die nicht gelesen werden konnte. */
export function fehlerKarte(datei: string, mtimeMs: number, jetzt: number, fehler: string): Karte {
  return {
    datei,
    name: datei.replace(/\.md$/i, ''),
    titel: datei,
    sitzung: '',
    eltern: '',
    ampel: null,
    x: null,
    y: null,
    seit: '',
    stand: '',
    wartetAuf: '',
    naechster: '',
    erfuellt: [],
    offen: [],
    probleme: [],
    mtimeMs,
    istAlt: mtimeMs > 0 && jetzt - mtimeMs > TAG_MS,
    legende: [],
    hinweise: [],
    fehler,
  }
}

/** Kürzel wie S5, N10, V1–V8, P1-P8, R11 (ein bis drei Großbuchstaben, Zahl, wahlweise Bereich). */
const KUERZEL = /\b[A-Z]{1,3}\d+(?:\s*[–-]\s*[A-Z]{0,3}\d+)?\b/g
const MAX_LEGENDE = 4
const MAX_ERKLAERUNG = 60

function kuerze(text: string): string {
  const t = text.replace(/\s+/g, ' ').replace(/[.;,:\s–-]+$/, '').trim()
  if (t.length <= MAX_ERKLAERUNG) return t
  const schnitt = t.slice(0, MAX_ERKLAERUNG)
  const leer = schnitt.lastIndexOf(' ')
  return `${schnitt.slice(0, leer > 20 ? leer : MAX_ERKLAERUNG)} …`
}

function maskiere(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s*[–-]\s*/g, '\\s*[–-]\\s*')
}

/** Steht das Kürzel in dieser Zeile schon mit Erklärung: „S5 (…)“, „S5: …“ oder am Zeilenanfang „S5 Pakete …“? */
function erklaertVorOrt(zeile: string, k: string): boolean {
  const m = maskiere(k)
  return new RegExp(`${m}\\s*[(:=]`).test(zeile) || new RegExp(`^${m}\\s+\\p{L}`, 'u').test(zeile)
}

/** Sucht die Erklärung eines Kürzels in der Datei: Klammer dahinter, sonst die Wörter dahinter am Zeilenanfang. */
function findeErklaerung(k: string, fundstellen: readonly string[]): string | null {
  const m = maskiere(k)
  // „Plan 08 R11 · Gesamtabnahme …“ (Titel): das Kürzel benennt die Sitzung selbst
  const titel = new RegExp(`${m}\\s*·\\s*([^·]+)`)
  for (const z of fundstellen) {
    const t = titel.exec(z)
    if (t) return kuerze(t[1]!)
  }
  // „S7 Kontrast zum Boden (Rand …): …“ am Zeilenanfang, Klammer eingeschlossen
  const anfang = new RegExp(`^${m}\\s+(\\p{L}[^(–;:]*(?:\\([^)]*\\))?)`, 'u')
  for (const z of fundstellen) {
    const t = anfang.exec(z)
    if (t) return kuerze(t[1]!)
  }
  const klammer = new RegExp(`${m}\\s*\\(([^)]{3,})\\)`)
  for (const z of fundstellen) {
    const t = klammer.exec(z)
    if (t) return kuerze(t[1]!)
  }
  const mitten = new RegExp(`(?:^|[,;]\\s*)${m}\\s+(\\p{L}[^,(–;]*)`, 'u')
  for (const z of fundstellen) {
    const t = mitten.exec(z)
    if (t) return kuerze(t[1]!)
  }
  return null
}

/**
 * Legende für die Kürzel, die in den gezeigten Zeilen ohne Erklärung stehen: aus dem
 * Abschnitt „Legende“ („- S5: …“), sonst aus der ersten Stelle der Datei, die es erklärt.
 */
export function legendeFuer(
  gezeigt: readonly string[],
  legendePunkte: readonly string[],
  fundstellen: readonly string[],
): { kuerzel: string; text: string }[] {
  const aus: { kuerzel: string; text: string }[] = []
  // Die gezeigten Zeilen selbst erklären nichts, sonst wird aus „R11 wertet ihn aus“ eine Legende.
  const quellen = fundstellen.filter(z => !gezeigt.includes(z))
  // Ein Kürzel, das in einer der gezeigten Zeilen schon erklärt ist, braucht keine Legende.
  const gesehen = new Set<string>()
  for (const zeile of gezeigt) {
    for (const treffer of zeile.matchAll(KUERZEL)) {
      if (erklaertVorOrt(zeile, treffer[0])) gesehen.add(treffer[0].replace(/\s+/g, ''))
    }
  }
  for (const zeile of gezeigt) {
    for (const treffer of zeile.matchAll(KUERZEL)) {
      const k = treffer[0]
      const schluessel = k.replace(/\s+/g, '')
      if (gesehen.has(schluessel)) continue
      gesehen.add(schluessel)
      const m = maskiere(k)
      const eintrag = legendePunkte
        .map(p => new RegExp(`^${m}\\s*[:=–-]\\s*(.+)$`).exec(p))
        .find(t => t !== null)
      const text = eintrag ? kuerze(eintrag[1]!) : findeErklaerung(k, quellen)
      if (text) aus.push({ kuerzel: k.replace(/\s+/g, ''), text })
      if (aus.length >= MAX_LEGENDE) return aus
    }
  }
  return aus
}

function abschnittsName(kopf: string): string {
  return kopf
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .replace(/[^a-z]/g, '')
}

/** Liest eine Statusdatei nach dem Format des Skills `sitzungsstatus`. */
export function parseStatus(datei: string, text: string, mtimeMs: number, jetzt: number): Karte {
  const zeilen = text.replace(/^﻿/, '').replace(/\r/g, '').split('\n')
  if (zeilen[0]?.trim() !== '---') {
    return fehlerKarte(datei, mtimeMs, jetzt, 'kein Kopfstück (erste Zeile ist nicht „---“)')
  }
  const ende = zeilen.findIndex((z, i) => i > 0 && z.trim() === '---')
  if (ende < 0) {
    return fehlerKarte(datei, mtimeMs, jetzt, 'Kopfstück ohne schließendes „---“')
  }

  const felder: Record<string, string> = {}
  for (const zeile of zeilen.slice(1, ende)) {
    const m = /^\s*([a-z_]+)\s*:\s?(.*)$/i.exec(zeile)
    if (m) felder[m[1]!.toLowerCase()] = m[2]!.trim()
  }

  const abschnitte: Record<string, string[]> = {}
  const rohe: Record<string, string[]> = {}
  let aktuell: string | null = null
  for (const zeile of zeilen.slice(ende + 1)) {
    const kopf = /^##\s+(.+?)\s*$/.exec(zeile)
    if (kopf) {
      aktuell = abschnittsName(kopf[1]!)
      abschnitte[aktuell] = []
      continue
    }
    if (aktuell === null) continue
    if (zeile.trim() !== '') (rohe[aktuell] ??= []).push(zeile.replace(/^\s*[-*]\s+/, '').trim())
    const punkt = /^\s*[-*]\s+(.*\S)\s*$/.exec(zeile)
    if (punkt) abschnitte[aktuell]!.push(punkt[1]!)
    else if (zeile.trim() !== '' && abschnitte[aktuell]!.length > 0 && /^\s/.test(zeile)) {
      // Fortsetzungszeile eines Punkts
      const liste = abschnitte[aktuell]!
      liste[liste.length - 1] += ' ' + zeile.trim()
    }
  }
  const liste = (n: string) =>
    (abschnitte[n] ?? []).filter(p => !/^(keine?s?|–|-|—)\.?$/i.test(p.replace(/[„“"]/g, '').trim()))

  const hinweise: string[] = []
  for (const f of PFLICHT) if (!felder[f]) hinweise.push(`Feld „${f}“ fehlt`)

  const roh = (felder.ampel ?? '').toLowerCase().replace('grün', 'gruen')
  let ampel: Ampel | null = null
  if ((AMPELN as readonly string[]).includes(roh)) ampel = roh as Ampel
  else if (roh !== '') hinweise.push(`ampel „${felder.ampel}“ ist nicht gruen/gelb/rot`)

  let x: number | null = null
  let y: number | null = null
  const fs = felder.fortschritt ?? ''
  if (fs !== '') {
    const m = /^(\d+)\s*\/\s*(\d+)$/.exec(fs)
    if (m && Number(m[2]) > 0) {
      x = Number(m[1])
      y = Number(m[2])
    } else hinweise.push(`fortschritt „${fs}“ ist nicht x/y`)
  }

  const naechsterAbschnitt = (abschnitte.naechsterschritt ?? [])[0] ?? ''
  const naechster = felder.naechster_schritt || naechsterAbschnitt
  const offen = liste('offen')
  // Erklärungen nur aus Titel, Auftrag, Erfüllt, Offen, Probleme: „Nächster Schritt“
  // und „Verlauf“ beginnen oft mit Kürzel und Verb („R11 wertet aus“).
  const fundstellen = [
    felder.titel ?? '',
    ...['auftrag', 'erfuellt', 'offen', 'probleme'].flatMap(n => rohe[n] ?? []),
  ]
  const legende = legendeFuer(
    [naechster, felder.wartet_auf ?? ''],
    abschnitte.legende ?? [],
    fundstellen,
  )

  return {
    datei,
    name: felder.name || datei.replace(/\.md$/i, ''),
    titel: felder.titel || felder.name || datei,
    sitzung: felder.sitzung ?? '',
    eltern: felder.eltern ?? '',
    ampel,
    x,
    y,
    seit: felder.seit ?? '',
    stand: felder.stand ?? '',
    wartetAuf: felder.wartet_auf ?? '',
    naechster,
    erfuellt: liste('erfuellt'),
    offen,
    legende,
    probleme: liste('probleme'),
    mtimeMs,
    istAlt: mtimeMs > 0 && jetzt - mtimeMs > TAG_MS,
    hinweise,
    fehler: null,
  }
}

/** Rang für die Reihenfolge: rot, gelb mit „wartet auf Jens“, übrige gelbe, fehlerhafte, grün. */
export function rang(k: Karte): number {
  if (k.ampel === 'rot') return 0
  if (k.ampel === 'gelb') return /\bjens\b/i.test(k.wartetAuf) ? 1 : 2
  if (k.ampel === 'gruen') return 4
  return 3
}

function vergleiche(a: Karte, b: Karte): number {
  return rang(a) - rang(b) || b.stand.localeCompare(a.stand) || a.name.localeCompare(b.name)
}

export type Zeile = { karte: Karte; tiefe: number }
export type Knoten = { karte: Karte; kinder: Knoten[] }

/** Dieselbe Ordnung wie `ordne`, als Baum: Untersitzungen unter ihrer Elternsitzung. */
export function baum(karten: readonly Karte[]): Knoten[] {
  const wurzeln: Knoten[] = []
  const stapel: Knoten[] = []
  for (const { karte, tiefe } of ordne(karten)) {
    const knoten: Knoten = { karte, kinder: [] }
    stapel.length = tiefe
    if (tiefe === 0) wurzeln.push(knoten)
    else stapel[tiefe - 1]!.kinder.push(knoten)
    stapel[tiefe] = knoten
  }
  return wurzeln
}

/** Alle gezählten Teilziele erledigt (`x = y`)? Sagt noch nicht, dass die Sitzung abgeschlossen ist. */
export function alleTeilziele(k: Karte): boolean {
  return k.x !== null && k.y !== null && k.x >= k.y
}

/**
 * Ist die Sitzung abgeschlossen? Nur bei grüner Ampel, ohne „wartet auf“, und mit
 * allen Teilzielen erledigt oder „archiviert“ im nächsten Schritt. 6/6 bei gelber
 * Ampel, die auf Jens wartet, ist damit nicht fertig.
 */
export function istFertig(k: Karte): boolean {
  return (
    k.ampel === 'gruen' &&
    k.wartetAuf.trim() === '' &&
    (alleTeilziele(k) || /archivier/i.test(k.naechster))
  )
}

/** „12:05“, wenn `stand` von heute ist, sonst „18.12. 09:00“. */
export function kurzStand(stand: string, jetzt: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}:\d{2})/.exec(stand)
  if (!m) return stand || '–'
  const d = new Date(jetzt)
  const heute = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  return `${m[1]}-${m[2]}-${m[3]}` === heute ? m[4]! : `${m[3]}.${m[2]}. ${m[4]}`
}

/** Textbalken aus `breite` Zellen: gefüllt und leer getrennt, damit sie verschieden gefärbt werden. */
export function balken(x: number, y: number, breite = 10): { voll: string; leer: string } {
  const n = Math.max(0, Math.min(breite, Math.round((x / y) * breite)))
  return { voll: '▰'.repeat(n), leer: '▱'.repeat(breite - n) }
}

/**
 * Ordnet die Karten: oben nach Rang, Untersitzungen (Feld `eltern`) eingerückt
 * unter ihrer Elternsitzung, wenn diese auch eine Datei hat.
 */
export function ordne(karten: readonly Karte[]): Zeile[] {
  const nachSitzung = new Map<string, Karte>()
  for (const k of karten) if (k.sitzung) nachSitzung.set(k.sitzung, k)

  const kinder = new Map<string, Karte[]>()
  const oben: Karte[] = []
  for (const k of karten) {
    const eltern = k.eltern && k.eltern !== k.sitzung ? nachSitzung.get(k.eltern) : undefined
    if (eltern) {
      const l = kinder.get(eltern.sitzung) ?? []
      l.push(k)
      kinder.set(eltern.sitzung, l)
    } else oben.push(k)
  }

  const zeilen: Zeile[] = []
  const gesehen = new Set<Karte>()
  const lege = (k: Karte, tiefe: number) => {
    if (gesehen.has(k)) return
    gesehen.add(k)
    zeilen.push({ karte: k, tiefe })
    for (const kind of [...(kinder.get(k.sitzung) ?? [])].sort(vergleiche)) lege(kind, tiefe + 1)
  }
  for (const k of [...oben].sort(vergleiche)) lege(k, 0)
  // Karten in einem Kreis aus Eltern-Verweisen: oben anhängen statt verlieren
  for (const k of [...karten].sort(vergleiche)) lege(k, 0)
  return zeilen
}

/** „vor 5 min“, „vor 3 h“, „vor 2 Tagen“. */
export function alter(jetzt: number, ms: number): string {
  if (ms <= 0) return 'unbekannt'
  const min = Math.max(0, Math.round((jetzt - ms) / 60000))
  if (min < 1) return 'gerade eben'
  if (min < 60) return `vor ${min} min`
  const h = Math.round(min / 60)
  if (h < 48) return `vor ${h} h`
  return `vor ${Math.round(h / 24)} Tagen`
}
