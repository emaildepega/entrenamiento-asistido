import { useCallback, useEffect, useMemo, useState } from 'react'
import { useParams } from 'react-router-dom'
import { parseISO } from 'date-fns'
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ExternalLink,
  Lock,
  Music,
  RefreshCw,
  Shuffle,
  Unlock,
} from 'lucide-react'
import { toast } from 'sonner'
import { EncabezadoPagina } from '@/components/EncabezadoPagina'
import { Boton, Cargando, Etiqueta, Tarjeta } from '@/components/ui'
import { usePlanActivo } from '@/hooks/usePlan'
import {
  CALENTAMIENTO_POR_DEFECTO,
  NIVELES,
  POZO_VACIO,
  VUELTA_POR_DEFECTO,
  bloquesDe,
  bloquesDeIntervals,
  claveBloque,
  claveHueco,
  conSigno,
  construirTramos,
  mmss,
  repartir,
  resumirPlan,
  temasDelPlan,
  type Bloque,
  type Nivel,
  type Pozo,
  type Tema,
} from '@/lib/bandaSonora'
import { aISO, intervaloDe, posicionEnPlan } from '@/lib/plan'
import {
  cuentaIntervals,
  entrenoIntervals,
  guardarClaveIntervals,
  sesionesIntervals,
  type CuentaIntervals,
  type EntrenoIntervals,
  type RespuestaSesiones,
  type SesionIntervals,
} from '@/lib/intervals'
import {
  asignarLista,
  crearPlaylist,
  cuentaSpotify,
  empezarConexion,
  guardarBandaSonora,
  listasAsignadas,
  listasDeSpotify,
  pozoDeMusica,
  pozoVacio,
  sincronizarMusica,
  type CuentaSpotify,
  type ListaAsignada,
  type ListaSpotify,
} from '@/lib/spotify'
import { fechaLarga } from '@/lib/utils'

/* Los colores de la dureza son los del temporizador de intervalos, para que
   "fuerte" sea del mismo color en el reloj y en la música. */
const TONO: Record<Nivel, { texto: string; fondo: string; borde: string }> = {
  suave: {
    texto: 'text-sky-300',
    fondo: 'bg-sky-500/10',
    borde: 'border-l-sky-400',
  },
  medio: {
    texto: 'text-amber-300',
    fondo: 'bg-amber-500/10',
    borde: 'border-l-amber-400',
  },
  duro: {
    texto: 'text-orange-300',
    fondo: 'bg-orange-500/10',
    borde: 'border-l-orange-400',
  },
}

const ETIQUETA_NIVEL: Record<Nivel, string> = {
  suave: 'Tranquila',
  medio: 'Intermedia',
  duro: 'Dura',
}

/** Los tres botones de dureza de un bloque. */
function SelectorDureza({
  valor,
  onCambio,
}: {
  valor: Nivel
  onCambio: (n: Nivel) => void
}) {
  return (
    <div
      role="group"
      aria-label="Dureza de la música"
      className="flex shrink-0 overflow-hidden rounded-xl border border-[var(--color-borde)]"
    >
      {NIVELES.map((n) => (
        <button
          key={n}
          type="button"
          aria-pressed={valor === n}
          onClick={() => onCambio(n)}
          className={`min-h-11 px-3 text-xs font-bold transition ${
            valor === n
              ? `${TONO[n].fondo} ${TONO[n].texto}`
              : 'text-[var(--color-suave)] hover:text-[var(--color-texto)]'
          } ${n !== 'suave' ? 'border-l border-[var(--color-borde)]' : ''}`}
        >
          {ETIQUETA_NIVEL[n]}
        </button>
      ))}
    </div>
  )
}

export default function BandaSonora() {
  const { fecha: fechaParam } = useParams()
  const { plan, cargando } = usePlanActivo()

  const fecha = useMemo(
    () => (fechaParam ? parseISO(fechaParam) : new Date()),
    [fechaParam],
  )
  const posicion = useMemo(
    () => (plan ? posicionEnPlan(plan, fecha) : null),
    [plan, fecha],
  )
  const dia = posicion?.dia ?? null
  const intervaloPlan = dia ? intervaloDe(dia, posicion!.semana) : null

  /* La sesión puede venir de dos sitios: del calendario de Intervals.icu, que
     es donde su entrenador cuelga los entrenos de bici con sus pasos reales, o
     del plan en PDF, que solo sabe "N series iguales" y es el recambio. */
  const [fuente, setFuente] = useState<'intervals' | 'plan'>('plan')
  const [cuentaIv, setCuentaIv] = useState<CuentaIntervals | null>(null)
  const [sesionesIv, setSesionesIv] = useState<SesionIntervals[]>([])
  const [elegidaIv, setElegidaIv] = useState<number | null>(null)
  const [entrenoIv, setEntrenoIv] = useState<EntrenoIntervals | null>(null)
  const [clave, setClave] = useState('')
  const [cargandoIv, setCargandoIv] = useState(false)
  const [preparandoIv, setPreparandoIv] = useState(true)
  /** Qué encontró en el calendario, para poder decirlo si no sale nada */
  const [informe, setInforme] = useState<RespuestaSesiones | null>(null)

  const [calentamientoMin, setCalentamientoMin] = useState(
    CALENTAMIENTO_POR_DEFECTO,
  )
  const [vueltaMin, setVueltaMin] = useState(VUELTA_POR_DEFECTO)
  const [durezas, setDurezas] = useState<Record<string, Nivel>>({})
  const [fijadas, setFijadas] = useState<Record<string, Tema>>({})
  const [semilla, setSemilla] = useState(1)

  const [cuenta, setCuenta] = useState<CuentaSpotify | null>(null)
  const [pozo, setPozo] = useState<Pozo>(POZO_VACIO)
  const [asignadas, setAsignadas] = useState<ListaAsignada[]>([])
  const [listas, setListas] = useState<ListaSpotify[] | null>(null)
  const [fuentesAbiertas, setFuentesAbiertas] = useState(false)
  const [preparando, setPreparando] = useState(true)
  const [trabajando, setTrabajando] = useState(false)
  const [creada, setCreada] = useState<{ url: string; temas: number } | null>(null)

  /* ------------------------------------------------- lo que hay en Spotify */
  const cargarEstado = useCallback(async () => {
    try {
      const c = await cuentaSpotify()
      setCuenta(c)
      if (c) {
        const [p, a] = await Promise.all([pozoDeMusica(), listasAsignadas()])
        setPozo(p)
        setAsignadas(a)
        if (pozoVacio(p)) setFuentesAbiertas(true)
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'No se ha podido leer la música')
    } finally {
      setPreparando(false)
    }
  }, [])

  useEffect(() => {
    void cargarEstado()
  }, [cargarEstado])

  /* ------------------------------------------- el entreno del entrenador  */
  const cargarEntreno = useCallback(async (id: number) => {
    setCargandoIv(true)
    try {
      setEntrenoIv(await entrenoIntervals(id))
      setElegidaIv(id)
      setFuente('intervals')
      // Lo confirmado y lo fijado era de otro entreno
      setDurezas({})
      setFijadas({})
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'No se ha podido traer el entreno')
    } finally {
      setCargandoIv(false)
    }
  }, [])

  const cargarCalendario = useCallback(
    async (preseleccionar: string | null) => {
      setCargandoIv(true)
      try {
        const respuesta = await sesionesIntervals()
        const { sesiones } = respuesta
        setSesionesIv(sesiones)
        setInforme(respuesta)
        // Si hay un entreno justo el día que se está mirando, ese
        const deHoy = preseleccionar
          ? sesiones.find((s) => s.fecha === preseleccionar && s.con_pasos)
          : undefined
        if (deHoy) await cargarEntreno(deHoy.id)
      } catch (e) {
        toast.error(e instanceof Error ? e.message : 'No se ha podido leer el calendario')
      } finally {
        setCargandoIv(false)
      }
    },
    [cargarEntreno],
  )

  const iso = aISO(fecha)
  useEffect(() => {
    let vivo = true
    void (async () => {
      try {
        const c = await cuentaIntervals()
        if (!vivo) return
        setCuentaIv(c)
        if (c) await cargarCalendario(iso)
      } finally {
        if (vivo) setPreparandoIv(false)
      }
    })()
    return () => {
      vivo = false
    }
  }, [iso, cargarCalendario])

  const conectarIntervals = async () => {
    const limpia = clave.trim()
    if (!limpia) return
    setCargandoIv(true)
    try {
      const r = await guardarClaveIntervals(limpia)
      setClave('')
      setCuentaIv(await cuentaIntervals())
      toast.success(`Intervals.icu conectado como ${r.nombre}`, {
        description: r.ftp ? `FTP ${r.ftp} W` : undefined,
      })
      await cargarCalendario(iso)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'No se ha podido conectar')
    } finally {
      setCargandoIv(false)
    }
  }

  const abrirFuentes = async () => {
    setFuentesAbiertas((v) => !v)
    if (listas === null && cuenta) {
      try {
        setListas(await listasDeSpotify())
      } catch (e) {
        toast.error(e instanceof Error ? e.message : 'No se han podido leer tus listas')
        setListas([])
      }
    }
  }

  const cambiarNivelLista = async (lista: ListaSpotify, nivel: Nivel | null) => {
    try {
      await asignarLista(lista, nivel)
      setAsignadas(await listasAsignadas())
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'No se ha podido guardar')
    }
  }

  const sincronizar = async () => {
    setTrabajando(true)
    try {
      const r = await sincronizarMusica()
      setPozo(await pozoDeMusica())
      toast.success(`${r.temas} canciones listas`, {
        description: `${r.porNivel.suave} tranquilas · ${r.porNivel.medio} intermedias · ${r.porNivel.duro} duras`,
      })
      setFuentesAbiertas(false)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'No se ha podido traer la música')
    } finally {
      setTrabajando(false)
    }
  }

  /* ------------------------------------------------------- bloques y plan  */
  const deIntervals = fuente === 'intervals' && Boolean(entrenoIv)

  const bloques: Bloque[] = useMemo(() => {
    const base = deIntervals
      ? bloquesDeIntervals(entrenoIv?.doc, entrenoIv?.ftp ?? cuentaIv?.ftp ?? null)
      : intervaloPlan
        ? bloquesDe(
            construirTramos(intervaloPlan, calentamientoMin, vueltaMin),
            intervaloPlan,
          )
        : []
    return base.map((b) => {
      const elegida = durezas[claveBloque(b)]
      return elegida ? { ...b, nivel: elegida } : b
    })
  }, [
    deIntervals,
    entrenoIv,
    cuentaIv,
    intervaloPlan,
    calentamientoMin,
    vueltaMin,
    durezas,
  ])

  const reparto = useMemo(
    () => repartir(bloques, pozo, { fijadas, semilla }),
    [bloques, pozo, fijadas, semilla],
  )
  const resumen = useMemo(() => resumirPlan(reparto), [reparto])

  const hayMusica = !pozoVacio(pozo)

  const crear = async () => {
    const temas = temasDelPlan(reparto)
    if (!temas.length) return
    setTrabajando(true)
    try {
      const comoSeLlama = deIntervals
        ? (entrenoIv?.nombre ?? 'Entreno')
        : (dia?.nombre ?? 'Entreno')
      const nombre = `${comoSeLlama} · ${fechaLarga(fecha)}`
      const descripcion = bloques
        .map((b) => `${b.nombre}: ${ETIQUETA_NIVEL[b.nivel].toLowerCase()}`)
        .join(' · ')
      const r = await crearPlaylist({
        nombre,
        descripcion,
        temas: temas.map((t) => t.id),
      })
      await guardarBandaSonora({
        fecha: aISO(fecha),
        nombre,
        bloques,
        cortes: reparto.flatMap((p) =>
          p.cortes.map((c) => ({
            en: c.en,
            bloque: p.bloque.nombre,
            nivel: p.bloque.nivel,
            track_id: c.tema.id,
            titulo: c.tema.titulo,
            artista: c.tema.artista,
            segundos: c.tema.segundos,
          })),
        ),
        playlist_id: r.playlist_id,
        playlist_url: r.url,
      })
      setCreada({ url: r.url, temas: r.anadidas })
      toast.success('Playlist creada en tu Spotify')
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'No se ha podido crear la lista')
    } finally {
      setTrabajando(false)
    }
  }

  /* --------------------------------------------------------------- estados */
  if (cargando || preparando || preparandoIv) {
    return <Cargando texto="Preparando la música…" />
  }

  // La pantalla NO depende del plan: el entreno sale del calendario de
  // Intervals.icu, lo tenga el plan ese día o no. Sin plan y sin conectar, el
  // paso 1 pide la clave, que es justo lo que hay que hacer.

  const duracionSesion = bloques.reduce((t, b) => t + b.segundos, 0)
  const resumenSesion = deIntervals
    ? (entrenoIv?.nombre ?? 'Entreno de tu entrenador')
    : intervaloPlan
      ? `${intervaloPlan.series}×${intervaloPlan.trabajo_min} min`
      : 'Sin entreno elegido'

  // El día del plan solo se nombra si ese día el plan tiene algo que decir
  const subtitulo = [dia?.nombre, fechaLarga(fecha), resumenSesion]
    .filter(Boolean)
    .join(' · ')

  return (
    <>
      <EncabezadoPagina
        titulo="Banda sonora"
        subtitulo={subtitulo}
      />

      {/* ------------------------------------------- de dónde sale la música */}
      <section className="mb-8">
        <button
          type="button"
          onClick={() => void abrirFuentes()}
          aria-expanded={fuentesAbiertas}
          className="flex w-full items-center gap-3 rounded-2xl border border-[var(--color-borde)] bg-[var(--color-tarjeta)] p-4 text-left"
        >
          <Music size={20} className="shrink-0 text-[var(--color-acento)]" />
          <span className="min-w-0 flex-1">
            <span className="block font-bold">De dónde sale la música</span>
            <span className="block text-sm text-[var(--color-suave)]">
              {!cuenta
                ? 'Spotify sin conectar'
                : hayMusica
                  ? `${pozo.suave.length} tranquilas · ${pozo.medio.length} intermedias · ${pozo.duro.length} duras`
                  : 'Falta decir qué lista es de cada dureza'}
            </span>
          </span>
          {cuenta && hayMusica && <Etiqueta tono="ok">Lista</Etiqueta>}
          {cuenta && !hayMusica && <Etiqueta tono="aviso">Pendiente</Etiqueta>}
          <ChevronDown
            size={18}
            className={`shrink-0 text-[var(--color-suave)] transition ${fuentesAbiertas ? 'rotate-180' : ''}`}
          />
        </button>

        {fuentesAbiertas && (
          <Tarjeta className="mt-2">
            {!cuenta ? (
              <>
                <p className="text-sm text-[var(--color-suave)]">
                  Hace falta dar permiso a la app para leer tus listas y crear
                  listas nuevas. No toca nada de lo que ya tienes.
                </p>
                <Boton
                  className="mt-3"
                  onClick={() =>
                    void empezarConexion().catch((e: unknown) =>
                      toast.error(
                        e instanceof Error ? e.message : 'No se ha podido conectar',
                      ),
                    )
                  }
                >
                  Conectar Spotify
                </Boton>
              </>
            ) : (
              <>
                <p className="text-sm text-[var(--color-suave)]">
                  Conectado como <strong>{cuenta.nombre || cuenta.spotify_id}</strong>.
                  Di de qué dureza es cada lista y la app sacará las canciones de
                  ahí. Una lista sin marcar no se usa.
                </p>

                {listas === null ? (
                  <p className="mt-3 text-sm text-[var(--color-suave)]">
                    Leyendo tus listas…
                  </p>
                ) : listas.length === 0 ? (
                  <p className="mt-3 text-sm text-[var(--color-suave)]">
                    No se han encontrado listas en tu biblioteca.
                  </p>
                ) : (
                  <ul className="mt-3 flex flex-col gap-2">
                    {listas.map((l) => {
                      const nivel =
                        asignadas.find((a) => a.playlist_id === l.id)?.nivel ?? null
                      return (
                        <li
                          key={l.id}
                          className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--color-borde)] p-2.5"
                        >
                          <span className="min-w-0 flex-1">
                            <span className="block truncate font-semibold">
                              {l.nombre}
                            </span>
                            <span className="block text-xs text-[var(--color-suave)]">
                              {l.total} canciones
                            </span>
                          </span>
                          <div className="flex shrink-0 overflow-hidden rounded-xl border border-[var(--color-borde)]">
                            {NIVELES.map((n) => (
                              <button
                                key={n}
                                type="button"
                                aria-pressed={nivel === n}
                                onClick={() =>
                                  void cambiarNivelLista(l, nivel === n ? null : n)
                                }
                                className={`min-h-11 px-3 text-xs font-bold transition ${
                                  nivel === n
                                    ? `${TONO[n].fondo} ${TONO[n].texto}`
                                    : 'text-[var(--color-suave)] hover:text-[var(--color-texto)]'
                                } ${n !== 'suave' ? 'border-l border-[var(--color-borde)]' : ''}`}
                              >
                                {ETIQUETA_NIVEL[n]}
                              </button>
                            ))}
                          </div>
                        </li>
                      )
                    })}
                  </ul>
                )}

                <Boton
                  className="mt-3"
                  disabled={trabajando || asignadas.length === 0}
                  onClick={() => void sincronizar()}
                >
                  <RefreshCw size={18} className={trabajando ? 'animate-spin' : ''} />
                  Traer las canciones
                </Boton>
              </>
            )}
          </Tarjeta>
        )}
      </section>

      {/* ------------------------------------------------- 1. ajustar bloques */}
      <section className="mb-8">
        <h2 className="mb-1 text-xs font-bold tracking-wider text-[var(--color-suave)] uppercase">
          Paso 1 · El entreno
        </h2>

        {!cuentaIv ? (
          <>
            <p className="mb-3 text-sm text-[var(--color-suave)]">
              Si tu entrenador te cuelga los entrenos en Intervals.icu, se pueden
              traer de ahí con sus pasos reales: duración y potencia de cada uno.
              Mientras no lo conectes, se usa el plan del PDF, que solo sabe
              «N series iguales».
            </p>
            <Tarjeta className="mb-3">
              <p className="text-sm text-[var(--color-suave)]">
                La clave se saca de{' '}
                <strong>intervals.icu → Settings → Developer Settings</strong>,
                abajo del todo. Se guarda en el servidor, no en este navegador.
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <input
                  id="clave-intervals"
                  type="password"
                  value={clave}
                  onChange={(e) => setClave(e.target.value)}
                  placeholder="Pega aquí tu clave"
                  autoComplete="off"
                  className="min-h-12 min-w-0 flex-1 rounded-xl border border-[var(--color-borde)] bg-transparent px-3"
                />
                <Boton
                  disabled={cargandoIv || !clave.trim()}
                  onClick={() => void conectarIntervals()}
                >
                  Conectar
                </Boton>
              </div>
            </Tarjeta>
          </>
        ) : (
          <>
            <p className="mb-3 text-sm text-[var(--color-suave)]">
              Conectado como <strong>{cuentaIv.nombre}</strong>
              {cuentaIv.ftp ? ` · FTP ${cuentaIv.ftp} W` : ''}. Elige el entreno
              del calendario: los bloques salen de sus pasos, y la dureza se
              propone por la potencia que pide cada uno.
            </p>
            <Tarjeta className="mb-3">
              {cargandoIv && sesionesIv.length === 0 ? (
                <p className="text-sm text-[var(--color-suave)]">
                  Leyendo tu calendario…
                </p>
              ) : sesionesIv.length === 0 ? (
                <div className="text-sm text-[var(--color-suave)]">
                  <p className="font-bold text-[var(--color-texto)]">
                    No he encontrado ningún entreno
                  </p>
                  {informe && (
                    <ul className="mt-2 list-disc pl-5">
                      <li>
                        He mirado del {informe.rango.desde.slice(8)}/
                        {informe.rango.desde.slice(5, 7)} al{' '}
                        {informe.rango.hasta.slice(8)}/
                        {informe.rango.hasta.slice(5, 7)}.
                      </li>
                      <li>
                        {informe.descartados.total === 0
                          ? 'El calendario no devolvió nada en esas fechas.'
                          : `Había ${informe.descartados.total} cosas en el calendario, pero ninguna es un entreno planificado: vienen como ${informe.descartados.categorias.join(', ')}.`}
                      </li>
                    </ul>
                  )}
                  <p className="mt-2">
                    Si tú sí ves el entreno en Intervals.icu, dímelo con su
                    nombre y la fecha: entonces el fallo está en cómo lo pido yo,
                    no en tu calendario.
                  </p>
                </div>
              ) : (
                <ul className="flex flex-col gap-2">
                  {sesionesIv.map((s) => {
                    const activa = deIntervals && elegidaIv === s.id
                    return (
                      <li key={s.id}>
                        <button
                          type="button"
                          disabled={!s.con_pasos || cargandoIv}
                          aria-pressed={activa}
                          onClick={() => void cargarEntreno(s.id)}
                          className={`flex w-full min-h-12 flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border p-2.5 text-left transition disabled:cursor-not-allowed disabled:opacity-50 ${
                            activa
                              ? 'border-[var(--color-acento)] bg-[var(--color-acento)]/10'
                              : 'border-[var(--color-borde)] hover:border-[var(--color-acento)]'
                          }`}
                        >
                          <span className="shrink-0 font-mono text-xs tabular-nums text-[var(--color-suave)]">
                            {s.fecha.slice(8, 10)}/{s.fecha.slice(5, 7)}
                          </span>
                          <span className="min-w-0 flex-1 truncate font-semibold">
                            {s.nombre}
                          </span>
                          {s.segundos > 0 && (
                            <span className="shrink-0 font-mono text-xs tabular-nums text-[var(--color-suave)]">
                              {mmss(s.segundos)}
                            </span>
                          )}
                          {!s.es_bici && s.tipo && (
                            <Etiqueta tono="neutro">{s.tipo}</Etiqueta>
                          )}
                          {!s.con_pasos && <Etiqueta tono="aviso">Sin pasos</Etiqueta>}
                          {activa && <Check size={16} className="shrink-0 text-[var(--color-acento)]" />}
                        </button>
                      </li>
                    )
                  })}
                </ul>
              )}
              {sesionesIv.some((s) => !s.con_pasos) && (
                <p className="mt-3 text-xs text-[var(--color-suave)]">
                  Los marcados «Sin pasos» no traen el detalle del entreno.
                  Ábrelos una vez en Intervals.icu y vuelve aquí.
                </p>
              )}
            </Tarjeta>
          </>
        )}

        {intervaloPlan && (
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <span className="text-xs font-bold text-[var(--color-suave)]">
              Sacar los bloques de:
            </span>
            <div className="flex overflow-hidden rounded-xl border border-[var(--color-borde)]">
              <button
                type="button"
                aria-pressed={deIntervals}
                disabled={!entrenoIv}
                onClick={() => setFuente('intervals')}
                className={`min-h-11 px-3 text-xs font-bold transition disabled:opacity-40 ${
                  deIntervals
                    ? 'bg-[var(--color-acento)]/15 text-[var(--color-acento)]'
                    : 'text-[var(--color-suave)] hover:text-[var(--color-texto)]'
                }`}
              >
                Intervals.icu
              </button>
              <button
                type="button"
                aria-pressed={!deIntervals}
                onClick={() => setFuente('plan')}
                className={`min-h-11 border-l border-[var(--color-borde)] px-3 text-xs font-bold transition ${
                  !deIntervals
                    ? 'bg-[var(--color-acento)]/15 text-[var(--color-acento)]'
                    : 'text-[var(--color-suave)] hover:text-[var(--color-texto)]'
                }`}
              >
                El plan del PDF
              </button>
            </div>
          </div>
        )}

        {deIntervals ? (
          <Tarjeta>
            <p className="text-sm text-[var(--color-suave)]">
              <strong className="text-[var(--color-texto)]">
                {entrenoIv?.nombre}
              </strong>{' '}
              · {bloques.length} bloques ·{' '}
              <span className="font-mono tabular-nums">
                {mmss(duracionSesion)}
              </span>
              . El calentamiento y la vuelta a la calma ya vienen dentro del
              entreno, no hay que ponerlos.
            </p>
          </Tarjeta>
        ) : intervaloPlan ? (
        <Tarjeta className="flex flex-wrap items-end gap-4">
          <label className="flex flex-col gap-1">
            <span className="text-xs font-bold text-[var(--color-suave)]">
              Calentamiento
            </span>
            <span className="flex items-center gap-2">
              <input
                id="calentamiento-min"
                type="number"
                min={0}
                max={60}
                value={calentamientoMin}
                onChange={(e) =>
                  setCalentamientoMin(
                    Math.max(0, Math.min(60, Number(e.target.value) || 0)),
                  )
                }
                className="min-h-11 w-20 rounded-xl border border-[var(--color-borde)] bg-transparent px-3 text-center font-mono tabular-nums"
              />
              <span className="text-sm text-[var(--color-suave)]">min</span>
            </span>
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs font-bold text-[var(--color-suave)]">
              Vuelta a la calma
            </span>
            <span className="flex items-center gap-2">
              <input
                id="vuelta-min"
                type="number"
                min={0}
                max={60}
                value={vueltaMin}
                onChange={(e) =>
                  setVueltaMin(Math.max(0, Math.min(60, Number(e.target.value) || 0)))
                }
                className="min-h-11 w-20 rounded-xl border border-[var(--color-borde)] bg-transparent px-3 text-center font-mono tabular-nums"
              />
              <span className="text-sm text-[var(--color-suave)]">min</span>
            </span>
          </label>
          <p className="text-sm text-[var(--color-suave)]">
            Total <strong className="font-mono tabular-nums">{mmss(duracionSesion)}</strong>{' '}
            en {bloques.length} bloques
          </p>
        </Tarjeta>
        ) : null}
      </section>

      {bloques.length === 0 ? (
        <Tarjeta>
          <p className="font-bold">Falta elegir el entreno</p>
          <p className="mt-1 text-sm text-[var(--color-suave)]">
            Elige arriba uno de los entrenos del calendario y aquí salen sus
            bloques con la dureza propuesta.
          </p>
        </Tarjeta>
      ) : (
      <>
      {/* -------------------------------------------- 2. confirmar la dureza */}
      <section className="mb-8">
        <h2 className="mb-1 text-xs font-bold tracking-wider text-[var(--color-suave)] uppercase">
          Paso 2 · Confirma la dureza
        </h2>
        <p className="mb-3 text-sm text-[var(--color-suave)]">
          {deIntervals
            ? 'Viene propuesto por la potencia que pide cada bloque: hasta el 75% de tu FTP tranquila, del 76 al 90 intermedia, y del 91 para arriba dura. Cambia lo que no te cuadre.'
            : 'Viene propuesto: dura en los intervalos, tranquila en el calentamiento y en las recuperaciones. Cambia lo que no te cuadre.'}
        </p>
        <ul className="flex flex-col gap-2">
          {bloques.map((b) => (
            <li
              key={claveBloque(b)}
              className={`flex flex-wrap items-center gap-3 rounded-2xl border border-l-4 border-[var(--color-borde)] bg-[var(--color-tarjeta)] p-3 ${TONO[b.nivel].borde}`}
            >
              <span className="min-w-0 flex-1">
                <span className="block font-semibold">{b.nombre}</span>
                <span className="block text-xs text-[var(--color-suave)]">
                  {b.detalle} · {mmss(b.segundos)}
                </span>
              </span>
              <SelectorDureza
                valor={b.nivel}
                onCambio={(n) => {
                  setDurezas((d) => ({ ...d, [claveBloque(b)]: n }))
                  // Lo fijado en ese bloque ya no vale: era de otra dureza
                  setFijadas((f) => {
                    const siguiente = { ...f }
                    Object.keys(siguiente).forEach((k) => {
                      if (k.startsWith(`${claveBloque(b)}#`)) delete siguiente[k]
                    })
                    return siguiente
                  })
                }}
              />
            </li>
          ))}
        </ul>
      </section>

      {/* --------------------------------------------------- 3. vista previa */}
      <section>
        <h2 className="mb-1 text-xs font-bold tracking-wider text-[var(--color-suave)] uppercase">
          Paso 3 · Vista previa
        </h2>
        <p className="mb-3 text-sm text-[var(--color-suave)]">
          Spotify no corta las canciones, así que el cuadre se hace eligiendo
          temas que encajen y descontando en el bloque siguiente lo que se fue de
          más. Hasta que pulses el botón del final, en tu cuenta no se escribe
          nada.
        </p>

        {!cuenta || !hayMusica ? (
          <Tarjeta className="border-amber-500/40 bg-amber-500/10">
            <div className="flex gap-3">
              <AlertTriangle size={20} className="mt-0.5 shrink-0 text-amber-400" />
              <div>
                <p className="font-bold">Aún no hay canciones</p>
                <p className="mt-1 text-sm text-[var(--color-suave)]">
                  {!cuenta
                    ? 'Conecta Spotify arriba y marca de qué dureza es cada lista.'
                    : 'Marca arriba de qué dureza es cada lista y pulsa «Traer las canciones».'}
                </p>
              </div>
            </div>
            <ul className="mt-4 flex flex-col gap-1.5">
              {reparto.map((p) => (
                <li
                  key={claveBloque(p.bloque)}
                  className="flex items-baseline gap-3 text-sm"
                >
                  <span className="w-24 shrink-0 font-mono text-xs tabular-nums text-[var(--color-suave)]">
                    {mmss(p.programado)}–{mmss(p.programado + p.bloque.segundos)}
                  </span>
                  <span className="min-w-0 flex-1 truncate font-semibold">
                    {p.bloque.nombre}
                  </span>
                  <span className={`shrink-0 text-xs font-bold ${TONO[p.bloque.nivel].texto}`}>
                    {ETIQUETA_NIVEL[p.bloque.nivel]}
                  </span>
                </li>
              ))}
            </ul>
          </Tarjeta>
        ) : (
          <>
            <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
              {[
                { valor: mmss(resumen.previsto), etiqueta: 'Sesión' },
                { valor: String(resumen.temas), etiqueta: 'Canciones' },
                {
                  valor: conSigno(resumen.suena - resumen.previsto),
                  etiqueta: 'Música vs. sesión',
                },
                { valor: conSigno(resumen.peorDeriva), etiqueta: 'Peor desfase' },
              ].map((c) => (
                <Tarjeta key={c.etiqueta} className="p-3">
                  <p className="font-mono text-xl font-bold tabular-nums">{c.valor}</p>
                  <p className="mt-0.5 text-[11px] font-bold tracking-wide text-[var(--color-suave)] uppercase">
                    {c.etiqueta}
                  </p>
                </Tarjeta>
              ))}
            </div>

            <ul className="flex flex-col gap-2">
              {reparto.map((p) => {
                const clavado = Math.abs(p.deriva) <= 30
                return (
                  <li
                    key={claveBloque(p.bloque)}
                    className={`overflow-hidden rounded-2xl border border-l-4 border-[var(--color-borde)] bg-[var(--color-tarjeta)] ${TONO[p.bloque.nivel].borde}`}
                  >
                    <div
                      className={`flex flex-wrap items-baseline gap-x-3 gap-y-1 px-3 py-2 ${TONO[p.bloque.nivel].fondo}`}
                    >
                      <span className={`font-bold ${TONO[p.bloque.nivel].texto}`}>
                        {p.bloque.nombre}
                      </span>
                      <span className="font-mono text-xs tabular-nums text-[var(--color-suave)]">
                        {mmss(p.programado)} → {mmss(p.programado + p.bloque.segundos)}
                      </span>
                      <span
                        className={`ml-auto font-mono text-xs font-bold tabular-nums ${
                          clavado ? 'text-green-400' : 'text-amber-400'
                        }`}
                        title="Desfase acumulado al acabar este bloque"
                      >
                        {Math.abs(p.deriva) <= 5 ? 'clavado' : conSigno(p.deriva)}
                      </span>
                    </div>

                    {p.cortes.length === 0 ? (
                      <p className="px-3 py-2.5 text-sm text-[var(--color-suave)] italic">
                        Sigue sonando la canción del bloque anterior.
                      </p>
                    ) : (
                      <ul>
                        {p.cortes.map((c) => {
                          const clave = claveHueco(p.bloque, c.pos)
                          return (
                            <li
                              key={clave}
                              className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-[var(--color-borde)]/60 px-3 py-2.5"
                            >
                              <span className="w-12 shrink-0 font-mono text-xs tabular-nums text-[var(--color-suave)]">
                                {mmss(c.en)}
                              </span>
                              <span className="min-w-0 flex-1">
                                <span className="block font-semibold">
                                  {c.tema.titulo}
                                </span>
                                <span className="block text-xs text-[var(--color-suave)]">
                                  {c.tema.artista}
                                </span>
                              </span>
                              <span className="shrink-0 font-mono text-xs tabular-nums text-[var(--color-suave)]">
                                {mmss(c.tema.segundos)}
                              </span>
                              <button
                                type="button"
                                aria-pressed={c.fijada}
                                aria-label={
                                  c.fijada
                                    ? `Soltar ${c.tema.titulo}`
                                    : `Fijar ${c.tema.titulo}`
                                }
                                onClick={() =>
                                  setFijadas((f) => {
                                    const siguiente = { ...f }
                                    if (siguiente[clave]) delete siguiente[clave]
                                    else siguiente[clave] = c.tema
                                    return siguiente
                                  })
                                }
                                className={`inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-xl border px-2.5 text-xs font-bold transition ${
                                  c.fijada
                                    ? 'border-[var(--color-acento)] text-[var(--color-acento)]'
                                    : 'border-[var(--color-borde)] text-[var(--color-suave)] hover:text-[var(--color-texto)]'
                                }`}
                              >
                                {c.fijada ? <Lock size={14} /> : <Unlock size={14} />}
                                {c.fijada ? 'Fijada' : 'Fijar'}
                              </button>
                            </li>
                          )
                        })}
                      </ul>
                    )}
                  </li>
                )
              })}
            </ul>

            <div className="mt-6 flex flex-wrap items-center gap-3 border-t border-[var(--color-borde)] pt-5">
              <Boton
                disabled={trabajando || resumen.temas === 0}
                onClick={() => void crear()}
              >
                <Check size={18} />
                Crear playlist en Spotify
              </Boton>
              <Boton
                variante="secundario"
                disabled={trabajando}
                onClick={() => {
                  setFijadas({})
                  setSemilla((s) => (s * 13 + 5) % 97 + 1)
                  setCreada(null)
                }}
              >
                <Shuffle size={18} />
                Otras canciones
              </Boton>
            </div>

            {creada && (
              <Tarjeta className="mt-3 border-green-500/40 bg-green-500/10">
                <p className="font-bold">
                  Playlist creada con {creada.temas} canciones
                </p>
                <a
                  href={creada.url}
                  target="_blank"
                  rel="noreferrer"
                  className="mt-2 inline-flex items-center gap-1.5 text-sm font-semibold text-[var(--color-acento)]"
                >
                  Abrirla en Spotify
                  <ExternalLink size={14} />
                </a>
              </Tarjeta>
            )}
          </>
        )}
      </section>
      </>
      )}
    </>
  )
}
