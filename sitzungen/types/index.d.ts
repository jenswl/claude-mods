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
  seit: string
  stand: string
  wartetAuf: string
  naechster: string
  erfuellt: string[]
  offen: string[]
  probleme: string[]
  mtimeMs: number
  /** Seit über 24 h nicht geändert (beim Lesen bestimmt). */
  istAlt: boolean
  /** Kürzel aus nächstem Schritt und wartet auf mit ihrer Erklärung (Legende oder Fundstelle). */
  legende: Legende[]
  /** Was an der Datei fehlt oder nicht stimmt; leer, wenn alles passt. */
  hinweise: string[]
  /** Gesetzt, wenn die Datei gar nicht gelesen werden konnte. */
  fehler: string | null
}

export type Stand = {
  ordner: string
  /** Zeitpunkt des letzten Lesens (ms seit 1970), 0 vor dem ersten. */
  geladen: number
  /** Gesetzt, wenn der Ordner selbst nicht gelesen werden konnte. */
  fehler: string | null
  karten: Karte[]
}

declare module 'claude-code' {
  interface PluginState {
    sitzungen: { stand: Shaped<Stand> }
  }
}
