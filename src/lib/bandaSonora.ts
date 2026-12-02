import type { Intervalo } from './tipos'

/**
 * La banda sonora del rodillo: qué suena en cada tramo del entreno.
 *
 * Los tramos son LOS MISMOS que cuenta el temporizador de intervalos, por eso
 * `construirTramos` vive aquí y no dentro del componente: si la música se
 * calculara con sus propios bloques, acabaría sonando a destiempo del reloj.
 *
 * Spotify no corta las canciones, así que el cuadre no se hace recortando sino
 * eligiendo temas cuya duración encaje en el bloque. Lo que se va de más en uno
 * se descuenta del siguiente, de forma que el error no crece a lo largo de la
 * sesión: ver `repartir`.
 */

export type Fase = 'calentamiento' | 'trabajo' | 'recuperacion' | 'vuelta'

export type Nivel = 'suave' | 'medio' | 'duro'

export const NIVELES: Nivel[] = ['suave', 'medio', 'duro']

export interface Tramo {
  fase: Fase
  segundos: number
  serie: number
}

/** Lo que el temporizador venía usando cuando el plan no dice otra cosa. */
export const CALENTAMIENTO_POR_DEFECTO = 15

/** La vuelta a la calma no la cuenta el temporizador; la música sí la cubre. */
export const VUELTA_POR_DEFECTO = 10

/**
 * Trocea la sesión de intervalos en tramos seguidos.
 *
 * `vueltaMin` es solo para la banda sonora: el temporizador lo deja en 0 y
 * termina con la última serie, como siempre.
 */
export function construirTramos(
  iv: Intervalo,
  calentamientoMin: number,
  vueltaMin = 0,
): Tramo[] {
  const tramos: Tramo[] = []
  if (calentamientoMin > 0) {
    tramos.push({
      fase: 'calentamiento',
      segundos: calentamientoMin * 60,
      serie: 0,
    })
  }
  for (let i = 1; i <= iv.series; i++) {
    tramos.push({ fase: 'trabajo', segundos: iv.trabajo_min * 60, serie: i })
    if (i < iv.series) {
      tramos.push({
        fase: 'recuperacion',
        segundos: iv.descanso_min * 60,
        serie: i,
      })
    }
  }
  if (vueltaMin > 0) {
    tramos.push({ fase: 'vuelta', segundos: vueltaMin * 60, serie: 0 })
  }
  return tramos
}

/** Qué dureza se propone para cada tipo de tramo antes de que él la confirme. */
const NIVEL_PROPUESTO: Record<Fase, Nivel> = {
  calentamiento: 'suave',
  trabajo: 'duro',
  recuperacion: 'suave',
  vuelta: 'suave',
}

export interface Bloque {
  /** posición en la sesión */
  id: number
  fase: Fase
  /** número de serie dentro de la fase; 0 en calentamiento y vuelta */
  serie: number
  nombre: string
  detalle: string
  segundos: number
  nivel: Nivel
}

/**
 * Identidad del bloque, que NO se mueve si cambian los minutos de
 * calentamiento. La posición sí se mueve, así que no sirve de clave: lo que él
 * marcó para "Intervalo 3" tiene que seguir siendo de Intervalo 3.
 */
export function claveBloque(b: Pick<Bloque, 'fase' | 'serie'>): string {
  return `${b.fase}:${b.serie}`
}

/** Clave del hueco que ocupa una canción: el bloque y su posición dentro. */
export function claveHueco(b: Pick<Bloque, 'fase' | 'serie'>, pos: number): string {
  return `${claveBloque(b)}#${pos}`
}

/** Pone nombre y dureza propuesta a cada tramo. */
export function bloquesDe(tramos: Tramo[], iv: Intervalo): Bloque[] {
  return tramos.map((t, i) => {
    let nombre: string
    let detalle: string
    if (t.fase === 'calentamiento') {
      nombre = 'Calentamiento'
      detalle = 'Antes de empezar las series'
    } else if (t.fase === 'vuelta') {
      nombre = 'Vuelta a la calma'
      detalle = 'Después de la última serie'
    } else if (t.fase === 'trabajo') {
      nombre = `Intervalo ${t.serie}`
      detalle = `${iv.trabajo_min} min fuerte · serie ${t.serie} de ${iv.series}`
    } else {
      nombre = `Recuperación ${t.serie}`
      detalle = `${iv.descanso_min} min suave`
    }
    return {
      id: i,
      fase: t.fase,
      serie: t.serie,
      nombre,
      detalle,
      segundos: t.segundos,
      nivel: NIVEL_PROPUESTO[t.fase],
    }
  })
}

/* ---------------------------------------------- entrenos de Intervals.icu */

/**
 * Un paso de un entrenamiento estructurado tal como lo manda Intervals.icu
 * dentro de `workout_doc`. Un paso puede contener otros y repetirlos (`reps`),
 * que es como vienen las series.
 */
export interface PasoIntervals {
  /** segundos */
  duration?: number
  reps?: number
  steps?: PasoIntervals[]
  /** el objetivo; `value` fijo, o `start`/`end` en las rampas */
  power?: { units?: string; value?: number; start?: number; end?: number }
  text?: string
}

/**
 * Los cortes son los de las zonas de potencia de Coggan: hasta Z2 se puede
 * hablar, Z3 ya cuesta, y de Z4 para arriba duele. Por eso la dureza de la
 * música se propone sola y él solo tiene que confirmarla.
 */
export const UMBRAL_MEDIO = 76
export const UMBRAL_DURO = 91

/** Lo que se supone a un paso sin objetivo de potencia: rodar suave. */
const FTP_SI_NO_SE_SABE = 65

/** Un bloque más corto que esto no da ni para media canción: se absorbe. */
const MINIMO_BLOQUE = 60

export function nivelDeFtp(porcentaje: number): Nivel {
  if (porcentaje >= UMBRAL_DURO) return 'duro'
  if (porcentaje >= UMBRAL_MEDIO) return 'medio'
  return 'suave'
}

function porcentajeDe(paso: PasoIntervals, ftpVatios: number | null): number {
  const pot = paso.power
  if (!pot) return FTP_SI_NO_SE_SABE
  const crudo =
    pot.start != null && pot.end != null
      ? (pot.start + pot.end) / 2 // en una rampa manda la media
      : pot.value
  if (crudo == null) return FTP_SI_NO_SE_SABE

  const unidad = (pot.units ?? '%ftp').toLowerCase()
  if (unidad === 'w' || unidad === 'watts') {
    if (!ftpVatios) return FTP_SI_NO_SE_SABE
    return Math.round((crudo / ftpVatios) * 100)
  }
  return Math.round(crudo)
}

interface PasoLlano {
  segundos: number
  ftp: number
}

/** Deshace las repeticiones y deja una lista seguida de pasos simples. */
function aplanar(
  pasos: PasoIntervals[] | undefined,
  ftpVatios: number | null,
  profundidad = 0,
): PasoLlano[] {
  if (!pasos || profundidad > 5) return []
  const llanos: PasoLlano[] = []
  pasos.forEach((paso) => {
    if (Array.isArray(paso.steps) && paso.steps.length) {
      const dentro = aplanar(paso.steps, ftpVatios, profundidad + 1)
      const veces = Math.max(1, Math.min(50, Math.round(paso.reps ?? 1)))
      for (let i = 0; i < veces; i++) llanos.push(...dentro)
      return
    }
    const segundos = Math.round(paso.duration ?? 0)
    if (segundos <= 0) return
    llanos.push({ segundos, ftp: porcentajeDe(paso, ftpVatios) })
  })
  return llanos
}

interface TramoFtp {
  nivel: Nivel
  segundos: number
  min: number
  max: number
}

/**
 * Convierte el entrenamiento del entrenador en bloques de música.
 *
 * Lo importante no es traducir paso a paso, sino AGRUPAR: un entreno real trae
 * veinte pasos de treinta segundos entre cambios de cadencia y rampas, y la
 * música no se puede cambiar cada medio minuto. Así que se juntan los pasos
 * seguidos que piden la misma dureza, y los tramos que aun así queden
 * demasiado cortos se absorben en el de al lado.
 */
export function bloquesDeIntervals(
  doc: { steps?: PasoIntervals[] } | null | undefined,
  ftpVatios: number | null = null,
): Bloque[] {
  const llanos = aplanar(doc?.steps, ftpVatios)
  if (!llanos.length) return []

  let tramos: TramoFtp[] = llanos.map((p) => ({
    nivel: nivelDeFtp(p.ftp),
    segundos: p.segundos,
    min: p.ftp,
    max: p.ftp,
  }))

  // Juntar y absorber se persiguen: al quitar un tramo corto, los dos que lo
  // rodeaban pueden quedar pegados y pedir la misma dureza. Se repite hasta
  // que una pasada no cambia nada.
  for (let vuelta = 0; vuelta < 10; vuelta++) {
    const juntos: TramoFtp[] = []
    tramos.forEach((t) => {
      const ultimo = juntos[juntos.length - 1]
      if (ultimo && ultimo.nivel === t.nivel) {
        ultimo.segundos += t.segundos
        ultimo.min = Math.min(ultimo.min, t.min)
        ultimo.max = Math.max(ultimo.max, t.max)
      } else {
        juntos.push({ ...t })
      }
    })

    let cortoIdx = -1
    if (juntos.length > 1) {
      cortoIdx = juntos.findIndex((t) => t.segundos < MINIMO_BLOQUE)
    }
    if (cortoIdx === -1) {
      tramos = juntos
      break
    }

    const corto = juntos[cortoIdx]
    const destino = juntos[cortoIdx - 1] ?? juntos[cortoIdx + 1]
    destino.segundos += corto.segundos
    destino.min = Math.min(destino.min, corto.min)
    destino.max = Math.max(destino.max, corto.max)
    juntos.splice(cortoIdx, 1)
    tramos = juntos
  }

  let nTrabajo = 0
  let nRecuperacion = 0
  return tramos.map((t, i) => {
    const primero = i === 0
    const ultimo = i === tramos.length - 1
    let fase: Fase
    let serie = 0
    let nombre: string

    if (t.nivel === 'suave' && primero) {
      fase = 'calentamiento'
      nombre = 'Calentamiento'
    } else if (t.nivel === 'suave' && ultimo) {
      fase = 'vuelta'
      nombre = 'Vuelta a la calma'
    } else if (t.nivel === 'suave') {
      fase = 'recuperacion'
      serie = ++nRecuperacion
      nombre = `Recuperación ${serie}`
    } else {
      fase = 'trabajo'
      serie = ++nTrabajo
      nombre = t.nivel === 'duro' ? `Intervalo ${serie}` : `Bloque ${serie}`
    }

    const potencia = t.min === t.max ? `${t.min}%` : `${t.min}–${t.max}%`
    return {
      id: i,
      fase,
      serie,
      nombre,
      detalle: `${potencia} de tu FTP`,
      segundos: t.segundos,
      nivel: t.nivel,
    }
  })
}

export interface Tema {
  /** id de la canción en Spotify */
  id: string
  titulo: string
  artista: string
  segundos: number
}

export interface Corte {
  tema: Tema
  /** segundo de la sesión en el que entra esta canción */
  en: number
  fijada: boolean
  /** posición dentro del bloque; con el id del bloque identifica el hueco */
  pos: number
}

export interface BloqueRepartido {
  bloque: Bloque
  cortes: Corte[]
  /** cuánta música suena en este bloque */
  suena: number
  /** segundo en el que TOCA empezar el bloque según la sesión */
  programado: number
  /** diferencia entre la música y la sesión al acabar el bloque */
  deriva: number
}

/** Canciones disponibles para cada dureza. */
export type Pozo = Record<Nivel, Tema[]>

export const POZO_VACIO: Pozo = { suave: [], medio: [], duro: [] }

/** Por debajo de esto, el hueco lo remata la canción que ya venía sonando. */
const MINIMO_HUECO = 30

/**
 * Reparte las canciones por los bloques.
 *
 * Lleva dos relojes: `programado` es el minuto al que toca empezar cada bloque
 * según la sesión, y `reloj` el minuto real de la música. La diferencia es la
 * deriva, se arrastra, y cada bloque intenta llenar lo que le toca MENOS lo que
 * ya se fue de más. Una canción entra solo si ACERCA el bloque a su duración;
 * si lo alejaría, el bloque se queda corto a propósito y lo cubre la siguiente.
 */
export function repartir(
  bloques: Bloque[],
  pozo: Pozo,
  opciones: { fijadas?: Record<string, Tema>; semilla?: number } = {},
): BloqueRepartido[] {
  const fijadas = opciones.fijadas ?? {}
  const semilla = opciones.semilla ?? 1
  const usadas = new Set<string>()
  Object.values(fijadas).forEach((t) => usadas.add(t.id))

  const plan: BloqueRepartido[] = []
  let programado = 0
  let reloj = 0

  bloques.forEach((b) => {
    const objetivo = b.segundos - (reloj - programado)
    const cortes: Corte[] = []
    let suena = 0
    let pos = 0

    // El tope solo está para que un pozo raro no pueda colgar la pantalla.
    for (let vuelta = 0; vuelta < 12; vuelta++) {
      if (objetivo - suena < MINIMO_HUECO) break

      const errorAhora = suena > 0 ? Math.abs(suena - objetivo) : Infinity
      const fijada = fijadas[claveHueco(b, pos)]
      let elegido: Tema | null = fijada ?? null

      if (!elegido) {
        let mejorCoste = Infinity
        pozo[b.nivel].forEach((tema, i) => {
          if (usadas.has(tema.id)) return
          // El término de la semilla solo desempata entre candidatos parecidos,
          // para que "cambiar" y "rehacer" den otra combinación.
          const coste =
            Math.abs(suena + tema.segundos - objetivo) +
            ((i * 37 + b.id * 11 + semilla * 53) % 13)
          if (coste < mejorCoste) {
            mejorCoste = coste
            elegido = tema
          }
        })
      }

      if (!elegido) break
      const tema: Tema = elegido
      if (Math.abs(suena + tema.segundos - objetivo) >= errorAhora) break

      usadas.add(tema.id)
      cortes.push({ tema, en: reloj + suena, fijada: Boolean(fijada), pos })
      suena += tema.segundos
      pos++
    }

    plan.push({
      bloque: b,
      cortes,
      suena,
      programado,
      deriva: reloj + suena - (programado + b.segundos),
    })
    programado += b.segundos
    reloj += suena
  })

  return plan
}

export interface Resumen {
  temas: number
  /** cuánto dura la sesión */
  previsto: number
  /** cuánta música hay en total */
  suena: number
  /** la deriva más grande que se alcanza en algún momento */
  peorDeriva: number
}

export function resumirPlan(plan: BloqueRepartido[]): Resumen {
  let temas = 0
  let previsto = 0
  let suena = 0
  let peorDeriva = 0
  plan.forEach((p) => {
    temas += p.cortes.length
    previsto += p.bloque.segundos
    suena += p.suena
    if (Math.abs(p.deriva) > Math.abs(peorDeriva)) peorDeriva = p.deriva
  })
  return { temas, previsto, suena, peorDeriva }
}

/** "4:05", y con signo para las derivas: "+0:12", "-0:50". */
export function mmss(segundos: number): string {
  const negativo = segundos < 0
  const s = Math.abs(Math.round(segundos))
  return `${negativo ? '-' : ''}${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

export function conSigno(segundos: number): string {
  return (segundos > 0 ? '+' : '') + mmss(segundos)
}

/** Las que sobran de un reparto, en el orden en que suenan. */
export function temasDelPlan(plan: BloqueRepartido[]): Tema[] {
  return plan.flatMap((p) => p.cortes.map((c) => c.tema))
}
