import type { Ampel, Karte } from '../types'

const AMPELN: readonly Ampel[] = ['gruen', 'gelb', 'rot']
const PFLICHT = ['name', 'titel', 'ampel', 'stand'] as const

/** Leere Karte für eine Datei, die nicht gelesen werden konnte. */
export function fehlerKarte(datei: string, mtimeMs: number, fehler: string): Karte {
  return {
    datei,
    name: datei.replace(/\.md$/i, ''),
    titel: datei,
    sitzung: '',
    eltern: '',
    ampel: null,
    x: null,
    y: null,
    stand: '',
    wartetAuf: '',
    naechster: '',
    erfuellt: [],
    offen: [],
    probleme: [],
    standMs: mtimeMs,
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

const NICHTS = /^(keine?[srn]?|nichts|niemand(en)?|–|-|—)\.?$/i

/** Steht da nur „keine“, „nichts“ oder ein Strich? */
function istNichts(text: string): boolean {
  return NICHTS.test(text.replace(/[„“"]/g, '').trim())
}

/** „2026-12-20 11:46“ (Ortszeit) als ms seit 1970, null wenn unlesbar. */
export function zeitVon(stand: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/.exec(stand)
  if (!m) return null
  const [j, mo, t, h, mi] = m.slice(1).map(Number) as [number, number, number, number, number]
  return new Date(j, mo - 1, t, h, mi).getTime()
}

/** Liest eine Statusdatei nach dem Format des Skills `sitzungsstatus`. */
export function parseStatus(datei: string, text: string, mtimeMs: number): Karte {
  const zeilen = text.replace(/^﻿/, '').replace(/\r/g, '').split('\n')
  if (zeilen[0]?.trim() !== '---') {
    return fehlerKarte(datei, mtimeMs, 'kein Kopfstück (erste Zeile ist nicht „---“)')
  }
  const ende = zeilen.findIndex((z, i) => i > 0 && z.trim() === '---')
  if (ende < 0) {
    return fehlerKarte(datei, mtimeMs, 'Kopfstück ohne schließendes „---“')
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
    (abschnitte[n] ?? []).filter(p => !istNichts(p))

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
  const wartetAuf = istNichts(felder.wartet_auf ?? '') ? '' : (felder.wartet_auf ?? '')
  // Erklärungen nur aus Titel, Auftrag, Erfüllt, Offen, Probleme: „Nächster Schritt“
  // und „Verlauf“ beginnen oft mit Kürzel und Verb („R11 wertet aus“).
  const fundstellen = [
    felder.titel ?? '',
    ...['auftrag', 'erfuellt', 'offen', 'probleme'].flatMap(n => rohe[n] ?? []),
  ]
  const legende = legendeFuer(
    [naechster, wartetAuf],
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
    stand: felder.stand ?? '',
    wartetAuf,
    naechster,
    erfuellt: liste('erfuellt'),
    offen,
    legende,
    probleme: liste('probleme'),
    standMs: zeitVon(felder.stand ?? '') ?? mtimeMs,
    hinweise,
    fehler: null,
  }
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
