export type Ampel = 'gruen' | 'gelb' | 'rot'

export type Legende = { kuerzel: string; text: string }

/** Eine Statusdatei, so weit sie sich lesen ließ. */
export type Karte = {
  datei: string
  name: string
  titel: string
  sitzung: string
  eltern: string
  ampel: Ampel | null
  /** Fortschritt x/y; beide null, wenn das Feld fehlt oder unlesbar ist. */
  x: number | null
  y: number | null
  stand: string
  /** Leer, wenn auf nichts gewartet wird (auch bei „nichts“, „keine“, „–“). */
  wartetAuf: string
  naechster: string
  erfuellt: string[]
  offen: string[]
  probleme: string[]
  /** Zeitpunkt der Angaben: das Feld `stand`, sonst das Änderungsdatum der Datei (ms seit 1970). */
  standMs: number
  /** Kürzel aus nächstem Schritt und wartet auf mit ihrer Erklärung (Legende oder Fundstelle). */
  legende: Legende[]
  /** Was an der Datei fehlt oder nicht stimmt; leer, wenn alles passt. */
  hinweise: string[]
  /** Gesetzt, wenn die Datei gar nicht gelesen werden konnte. */
  fehler: string | null
}

/** Was die Desktop-App über eine Sitzung weiß. */
export type AppSitzung = {
  id: string
  titel: string
  /** Kurzname, den die startende Sitzung vergeben hat. */
  name: string
  zustand: 'arbeitet' | 'wartet' | 'ungelesen' | 'fehler' | 'ruht'
  /** Archiviert oder gelöscht: erscheint nicht mehr. */
  istWeg: boolean
  eltern: string
  ordner: string
  aktivMs: number
}

/** Was eine laufende Sitzung selbst über sich meldet (über den gemeinsamen Speicher der Mod). */
export type Puls = {
  id: string
  /** Zeitpunkt der Meldung; ältere als einige Minuten zählen nicht. */
  t: number
  zustand: 'busy' | 'waiting' | 'idle'
  ziel: { text: string; seit: number } | null
  aufgabe: { text: string; nr: number; von: number } | null
  agenten: string[]
}

export type Aufgabe = { text: string; status: 'pending' | 'in_progress' | 'completed' }

export type Stand = {
  ordner: string
  /** Zeitpunkt des letzten Lesens (ms seit 1970), 0 vor dem ersten. */
  geladen: number
  /** Gesetzt, wenn der Ordner selbst nicht gelesen werden konnte. */
  fehler: string | null
  karten: Karte[]
  /** null: die App gibt keine Auskunft (Terminal), es zählen nur die Statusdateien. */
  app: AppSitzung[] | null
  puls: Puls[]
}

declare module 'claude-code' {
  interface PluginState {
    sitzungen: {
      stand: Shaped<Stand>
      /** Aufgabenliste dieser Sitzung. */
      aufgaben: Aufgabe[]
      /** Ziel dieser Sitzung (/goal). */
      ziel: { text: string; seit: number } | null
      /** Aufgeklappte Abschnitte und Karten. */
      auf: Record<string, boolean>
    }
  }
}
