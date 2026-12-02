import { supabase } from './supabase'
import { NIVELES, POZO_VACIO, type Nivel, type Pozo, type Tema } from './bandaSonora'

/**
 * Lo que la app sabe de Spotify. Los tokens viven en la función `spotify` del
 * servidor; desde aquí solo se pide y se lee.
 *
 * El login va con PKCE: el navegador se inventa un testigo secreto, manda solo
 * su huella al pedir permiso, y lo entrega al canjear el código. Así la app no
 * necesita guardar ningún secreto de Spotify en ninguna parte.
 */

export interface CuentaSpotify {
  spotify_id: string
  nombre: string
  premium: boolean
  scope: string
}

export interface ListaSpotify {
  id: string
  nombre: string
  total: number
  de: string
}

export interface ListaAsignada {
  playlist_id: string
  nombre: string
  nivel: Nivel
  total_temas: number
}

const CLAVE_ESTADO = 'ea:spotify-state'
const CLAVE_VERIFIER = 'ea:spotify-verifier'

async function llamar<T>(cuerpo: Record<string, unknown>): Promise<T> {
  if (!supabase) throw new Error('La música necesita que entres con tu cuenta')
  const { data, error } = await supabase.functions.invoke('spotify', {
    body: cuerpo,
  })
  if (error) {
    // El mensaje útil viene en el cuerpo de la respuesta, no en el error
    const detalle = (data as { error?: string } | null)?.error
    throw new Error(detalle ?? error.message)
  }
  if ((data as { error?: string })?.error) {
    throw new Error((data as { error: string }).error)
  }
  return data as T
}

/* ------------------------------------------------------------------ login  */

const ALFABETO =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~'

function testigoAleatorio(largo = 64): string {
  const bytes = crypto.getRandomValues(new Uint8Array(largo))
  return Array.from(bytes, (b) => ALFABETO[b % ALFABETO.length]).join('')
}

function base64url(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  let texto = ''
  for (const b of bytes) texto += String.fromCharCode(b)
  return btoa(texto).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

async function huellaDe(verifier: string): Promise<string> {
  const datos = new TextEncoder().encode(verifier)
  return base64url(await crypto.subtle.digest('SHA-256', datos))
}

/** Manda al usuario a Spotify a dar permiso. */
export async function empezarConexion(): Promise<void> {
  const verifier = testigoAleatorio()
  const testigo = crypto.randomUUID()
  sessionStorage.setItem(CLAVE_VERIFIER, verifier)
  sessionStorage.setItem(CLAVE_ESTADO, testigo)

  const { url } = await llamar<{ url: string }>({
    accion: 'url',
    origen: window.location.origin,
    state: testigo,
    challenge: await huellaDe(verifier),
  })
  window.location.href = url
}

export function testigoValido(state: string | null): boolean {
  const guardado = sessionStorage.getItem(CLAVE_ESTADO)
  sessionStorage.removeItem(CLAVE_ESTADO)
  return Boolean(guardado) && guardado === state
}

export async function completarConexion(
  code: string,
): Promise<{ nombre: string; premium: boolean }> {
  const verifier = sessionStorage.getItem(CLAVE_VERIFIER)
  sessionStorage.removeItem(CLAVE_VERIFIER)
  if (!verifier) {
    throw new Error(
      'Se ha perdido el testigo de la conexión. Vuelve a empezar desde Ajustes.',
    )
  }
  return llamar<{ nombre: string; premium: boolean }>({
    accion: 'conectar',
    code,
    verifier,
    origen: window.location.origin,
  })
}

export async function desconectarSpotify(): Promise<void> {
  await llamar({ accion: 'desconectar' })
}

export async function cuentaSpotify(): Promise<CuentaSpotify | null> {
  if (!supabase) return null
  const { data: auth } = await supabase.auth.getSession()
  const userId = auth.session?.user.id
  if (!userId) return null

  const { data, error } = await supabase
    .from('spotify_cuentas')
    .select('spotify_id, nombre, premium, scope')
    .eq('user_id', userId)
    .maybeSingle()

  if (error) return null
  return (data as CuentaSpotify | null) ?? null
}

/* ------------------------------------------------------- listas y canciones */

export async function listasDeSpotify(): Promise<ListaSpotify[]> {
  const { listas } = await llamar<{ listas: ListaSpotify[] }>({ accion: 'listas' })
  return listas
}

export async function listasAsignadas(): Promise<ListaAsignada[]> {
  if (!supabase) return []
  const { data: auth } = await supabase.auth.getSession()
  const userId = auth.session?.user.id
  if (!userId) return []

  const { data, error } = await supabase
    .from('musica_listas')
    .select('playlist_id, nombre, nivel, total_temas')
    .eq('user_id', userId)
  if (error) return []
  return (data as ListaAsignada[] | null) ?? []
}

/** Pone (o quita) una lista en un nivel de dureza. */
export async function asignarLista(
  lista: ListaSpotify,
  nivel: Nivel | null,
): Promise<void> {
  if (!supabase) throw new Error('Hace falta entrar con tu cuenta')
  const { data: auth } = await supabase.auth.getSession()
  const userId = auth.session?.user.id
  if (!userId) throw new Error('Hace falta entrar con tu cuenta')

  if (nivel === null) {
    const { error } = await supabase
      .from('musica_listas')
      .delete()
      .eq('user_id', userId)
      .eq('playlist_id', lista.id)
    if (error) throw new Error(error.message)
    return
  }

  const { error } = await supabase.from('musica_listas').upsert({
    user_id: userId,
    playlist_id: lista.id,
    nombre: lista.nombre,
    nivel,
    total_temas: lista.total,
  })
  if (error) throw new Error(error.message)
}

interface TemaCrudo {
  id: string
  titulo: string
  artista: string
  artista_id: string | null
  duracion_ms: number
}

/**
 * Trae las canciones de las listas asignadas y apunta la dureza de cada una.
 * Se hace de vez en cuando, no en cada entreno: una vez sabida la dureza de una
 * canción, ya no hace falta volver a preguntar por ella.
 */
export async function sincronizarMusica(): Promise<{
  temas: number
  porNivel: Record<Nivel, number>
}> {
  if (!supabase) throw new Error('Hace falta entrar con tu cuenta')
  const { data: auth } = await supabase.auth.getSession()
  const userId = auth.session?.user.id
  if (!userId) throw new Error('Hace falta entrar con tu cuenta')

  const asignadas = await listasAsignadas()
  if (!asignadas.length) {
    throw new Error('Antes di qué lista es suave, cuál intermedia y cuál dura')
  }

  const { porLista } = await llamar<{ porLista: Record<string, TemaCrudo[]> }>({
    accion: 'temas',
    listas: asignadas.map((l) => l.playlist_id),
  })

  // Si una canción está en dos listas de distinta dureza, gana la más dura:
  // más vale pasarse de fuerte en un intervalo que quedarse corto.
  const peso: Record<Nivel, number> = { suave: 0, medio: 1, duro: 2 }
  const mejor = new Map<string, { tema: TemaCrudo; nivel: Nivel }>()

  asignadas.forEach((lista) => {
    ;(porLista[lista.playlist_id] ?? []).forEach((tema) => {
      const previo = mejor.get(tema.id)
      if (!previo || peso[lista.nivel] > peso[previo.nivel]) {
        mejor.set(tema.id, { tema, nivel: lista.nivel })
      }
    })
  })

  const filas = Array.from(mejor.values()).map(({ tema, nivel }) => ({
    user_id: userId,
    track_id: tema.id,
    titulo: tema.titulo,
    artista: tema.artista,
    duracion_ms: tema.duracion_ms,
    nivel,
    origen: 'lista' as const,
  }))

  // Se sube por tandas: una biblioteca grande no entra en una sola petición.
  for (let i = 0; i < filas.length; i += 500) {
    const { error } = await supabase
      .from('musica_temas')
      .upsert(filas.slice(i, i + 500), { onConflict: 'user_id,track_id' })
    if (error) throw new Error(error.message)
  }

  const porNivel: Record<Nivel, number> = { suave: 0, medio: 0, duro: 0 }
  filas.forEach((f) => porNivel[f.nivel]++)
  return { temas: filas.length, porNivel }
}

/** Todas las canciones que hay apuntadas, repartidas por dureza. */
export async function pozoDeMusica(): Promise<Pozo> {
  if (!supabase) return POZO_VACIO
  const { data: auth } = await supabase.auth.getSession()
  const userId = auth.session?.user.id
  if (!userId) return POZO_VACIO

  const pozo: Pozo = { suave: [], medio: [], duro: [] }
  // Supabase devuelve 1000 filas como máximo por petición.
  for (let desde = 0; ; desde += 1000) {
    const { data, error } = await supabase
      .from('musica_temas')
      .select('track_id, titulo, artista, duracion_ms, nivel')
      .eq('user_id', userId)
      .range(desde, desde + 999)
    if (error) throw new Error(error.message)
    const filas = (data ?? []) as {
      track_id: string
      titulo: string
      artista: string
      duracion_ms: number
      nivel: Nivel
    }[]
    filas.forEach((f) => {
      const tema: Tema = {
        id: f.track_id,
        titulo: f.titulo,
        artista: f.artista,
        segundos: Math.round(f.duracion_ms / 1000),
      }
      if (NIVELES.includes(f.nivel)) pozo[f.nivel].push(tema)
    })
    if (filas.length < 1000) break
  }
  return pozo
}

export function pozoVacio(pozo: Pozo): boolean {
  return NIVELES.every((n) => pozo[n].length === 0)
}

/* ---------------------------------------------------------- crear la lista */

export async function crearPlaylist(opciones: {
  nombre: string
  descripcion: string
  temas: string[]
}): Promise<{ playlist_id: string; url: string; anadidas: number }> {
  return llamar({ accion: 'crear-playlist', ...opciones })
}

/** Guarda lo generado, para poder volver a verlo desde el historial. */
export async function guardarBandaSonora(datos: {
  fecha: string
  nombre: string
  bloques: unknown
  cortes: unknown
  playlist_id: string | null
  playlist_url: string | null
}): Promise<void> {
  if (!supabase) return
  const { data: auth } = await supabase.auth.getSession()
  const userId = auth.session?.user.id
  if (!userId) return
  await supabase.from('bandas_sonoras').insert({ user_id: userId, ...datos })
}
