// Conexión con Spotify. Todo lo que toca los tokens del usuario pasa por aquí:
// el navegador nunca los ve.
//
// El login va con PKCE, así que esta app NO tiene secreto: solo hace falta el
// SPOTIFY_CLIENT_ID, que no es información reservada. El testigo secreto
// (code_verifier) lo genera el navegador, se queda allí, y solo viaja al
// canjear el código.
//
// Acciones:
//   url            → la dirección a la que mandar al usuario a dar permiso
//   conectar       → cambia el código de vuelta por los tokens
//   listas         → sus playlists, para decir cuál es suave, media o dura
//   temas          → las canciones de unas listas (o las guardadas)
//   generos        → los géneros de unos artistas, para filtrar por estilo
//   crear-playlist → crea la lista con las canciones en el orden dado
//   desconectar    → borra lo guardado

import { createClient } from 'npm:@supabase/supabase-js@2'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers':
    'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

const AUTORIZAR = 'https://accounts.spotify.com/authorize'
const TOKEN = 'https://accounts.spotify.com/api/token'
const API = 'https://api.spotify.com/v1'

/**
 * Permisos mínimos: leer sus listas y sus canciones guardadas, y crear listas
 * nuevas privadas. No se pide control de la reproducción: eso haría falta solo
 * para dirigir el Spotify del móvil desde la app, que es otra cosa.
 */
const SCOPE = [
  'playlist-read-private',
  'playlist-read-collaborative',
  'user-library-read',
  'user-top-read',
  'playlist-modify-private',
].join(' ')

/** Se renueva un poco antes de que caduque, para no apurar. */
const MARGEN_MS = 60_000

interface Cuenta {
  user_id: string
  spotify_id: string
  nombre: string
  premium: boolean
  access_token: string
  refresh_token: string
  expira_en: string
  scope: string
}

type Admin = ReturnType<typeof createClient>

function clienteId(): string | null {
  return Deno.env.get('SPOTIFY_CLIENT_ID') ?? null
}

/** El redirect_uri tiene que ser idéntico al pedir permiso y al canjear. */
function destinoDeVuelta(origen: string): string {
  return `${origen.replace(/\/$/, '')}/spotify`
}

async function pedirToken(cuerpo: Record<string, string>) {
  const res = await fetch(TOKEN, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: clienteId()!, ...cuerpo }),
  })
  const datos = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new Error(
      datos?.error_description ??
        datos?.error ??
        'Spotify ha rechazado la petición de acceso',
    )
  }
  return datos as {
    access_token: string
    refresh_token?: string
    expires_in: number
    scope?: string
  }
}

/**
 * Devuelve un access_token válido, renovándolo si hace falta. Spotify a veces
 * manda un refresh_token nuevo al renovar; si llega, sustituye al anterior.
 */
async function tokenDe(admin: Admin, userId: string): Promise<string> {
  const { data } = await admin
    .from('spotify_cuentas')
    .select('*')
    .eq('user_id', userId)
    .maybeSingle()

  const cuenta = data as Cuenta | null
  if (!cuenta) throw new Error('Todavía no has conectado Spotify')

  if (new Date(cuenta.expira_en).getTime() - MARGEN_MS > Date.now()) {
    return cuenta.access_token
  }

  const nuevo = await pedirToken({
    grant_type: 'refresh_token',
    refresh_token: cuenta.refresh_token,
  })
  await admin
    .from('spotify_cuentas')
    .update({
      access_token: nuevo.access_token,
      refresh_token: nuevo.refresh_token ?? cuenta.refresh_token,
      expira_en: new Date(Date.now() + nuevo.expires_in * 1000).toISOString(),
    })
    .eq('user_id', userId)

  return nuevo.access_token
}

async function spotify<T>(
  token: string,
  ruta: string,
  opciones: RequestInit = {},
): Promise<T> {
  const res = await fetch(ruta.startsWith('http') ? ruta : `${API}${ruta}`, {
    ...opciones,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(opciones.headers ?? {}),
    },
  })
  if (res.status === 204) return null as T
  const datos = await res.json().catch(() => ({}))
  if (!res.ok) {
    const mensaje = (datos as { error?: { message?: string } })?.error?.message
    if (res.status === 429) {
      throw new Error('Spotify está pidiendo esperar un momento. Prueba otra vez en unos segundos.')
    }
    throw new Error(mensaje ?? `Spotify ha respondido ${res.status}`)
  }
  return datos as T
}

interface TrackSpotify {
  id: string | null
  name: string
  duration_ms: number
  is_local?: boolean
  artists?: { id: string; name: string }[]
}

/** Lo que la app necesita de una canción, y nada más. */
function aTema(t: TrackSpotify | null | undefined) {
  if (!t || !t.id || t.is_local) return null
  return {
    id: t.id,
    titulo: t.name,
    artista: (t.artists ?? []).map((a) => a.name).join(', '),
    artista_id: t.artists?.[0]?.id ?? null,
    duracion_ms: t.duration_ms,
  }
}

/** Recorre una colección paginada de Spotify hasta el final (o hasta el tope). */
async function todasLasPaginas<T>(
  token: string,
  primera: string,
  tope = 2000,
): Promise<T[]> {
  const items: T[] = []
  let url: string | null = primera
  while (url && items.length < tope) {
    const pagina = await spotify<{ items: T[]; next: string | null }>(token, url)
    items.push(...(pagina.items ?? []))
    url = pagina.next
  }
  return items
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  const json = (cuerpo: unknown, status = 200) =>
    new Response(JSON.stringify(cuerpo), {
      status,
      headers: { ...CORS, 'Content-Type': 'application/json' },
    })

  try {
    if (!clienteId()) {
      return json(
        {
          error:
            'Falta configurar SPOTIFY_CLIENT_ID en los secretos del proyecto',
        },
        500,
      )
    }

    const cabecera = req.headers.get('Authorization')
    if (!cabecera) return json({ error: 'Falta la autenticación' }, 401)

    const supabase = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_ANON_KEY')!,
      { global: { headers: { Authorization: cabecera } } },
    )
    const { data: auth, error: errorAuth } = await supabase.auth.getUser()
    if (errorAuth || !auth.user) return json({ error: 'Sesión no válida' }, 401)
    const userId = auth.user.id

    // Los tokens de Spotify no pasan por RLS: los gestiona solo esta función.
    const admin = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
      { auth: { persistSession: false } },
    )

    const cuerpo = await req.json()
    const { accion, code, origen, state, verifier, challenge } = cuerpo

    /* ------------------------------------------------------------- url --- */
    if (accion === 'url') {
      if (typeof origen !== 'string' || !/^https?:\/\//.test(origen)) {
        return json({ error: 'Origen no válido' }, 400)
      }
      if (typeof challenge !== 'string' || challenge.length < 40) {
        return json({ error: 'Falta el testigo de seguridad' }, 400)
      }
      const url = new URL(AUTORIZAR)
      url.searchParams.set('client_id', clienteId()!)
      url.searchParams.set('response_type', 'code')
      url.searchParams.set('redirect_uri', destinoDeVuelta(origen))
      url.searchParams.set('scope', SCOPE)
      url.searchParams.set('code_challenge_method', 'S256')
      url.searchParams.set('code_challenge', challenge)
      if (typeof state === 'string' && state) url.searchParams.set('state', state)
      return json({ url: url.toString() })
    }

    /* -------------------------------------------------------- conectar --- */
    if (accion === 'conectar') {
      if (typeof code !== 'string' || !code) {
        return json({ error: 'Falta el código de Spotify' }, 400)
      }
      if (typeof verifier !== 'string' || !verifier) {
        return json({ error: 'Falta el testigo de seguridad' }, 400)
      }
      if (typeof origen !== 'string' || !/^https?:\/\//.test(origen)) {
        return json({ error: 'Origen no válido' }, 400)
      }

      const datos = await pedirToken({
        grant_type: 'authorization_code',
        code,
        redirect_uri: destinoDeVuelta(origen),
        code_verifier: verifier,
      })
      if (!datos.refresh_token) {
        return json(
          { error: 'Spotify no ha devuelto permiso duradero. Vuelve a intentarlo.' },
          400,
        )
      }

      const yo = await spotify<{
        id: string
        display_name?: string
        product?: string
      }>(datos.access_token, '/me')

      await admin.from('spotify_cuentas').upsert({
        user_id: userId,
        spotify_id: yo.id,
        nombre: yo.display_name ?? '',
        premium: yo.product === 'premium',
        access_token: datos.access_token,
        refresh_token: datos.refresh_token,
        expira_en: new Date(Date.now() + datos.expires_in * 1000).toISOString(),
        scope: datos.scope ?? SCOPE,
      })

      return json({
        nombre: yo.display_name ?? yo.id,
        premium: yo.product === 'premium',
      })
    }

    /* ---------------------------------------------------------- listas --- */
    if (accion === 'listas') {
      const token = await tokenDe(admin, userId)
      const items = await todasLasPaginas<{
        id: string
        name: string
        tracks?: { total: number }
        owner?: { display_name?: string }
      }>(token, '/me/playlists?limit=50')

      return json({
        listas: items
          .filter((l) => l && l.id)
          .map((l) => ({
            id: l.id,
            nombre: l.name,
            total: l.tracks?.total ?? 0,
            de: l.owner?.display_name ?? '',
          })),
      })
    }

    /* ----------------------------------------------------------- temas --- */
    if (accion === 'temas') {
      const token = await tokenDe(admin, userId)
      const listas: string[] = Array.isArray(cuerpo.listas) ? cuerpo.listas : []
      const guardadas = cuerpo.guardadas === true

      const porLista: Record<string, ReturnType<typeof aTema>[]> = {}

      for (const id of listas.slice(0, 12)) {
        if (typeof id !== 'string' || !id) continue
        const items = await todasLasPaginas<{ track: TrackSpotify | null }>(
          token,
          `/playlists/${encodeURIComponent(id)}/tracks?limit=100&fields=items(track(id,name,duration_ms,is_local,artists(id,name))),next`,
        )
        porLista[id] = items
          .map((i) => aTema(i?.track))
          .filter((t): t is NonNullable<typeof t> => t !== null)
      }

      if (guardadas) {
        const items = await todasLasPaginas<{ track: TrackSpotify | null }>(
          token,
          '/me/tracks?limit=50',
        )
        porLista['__guardadas'] = items
          .map((i) => aTema(i?.track))
          .filter((t): t is NonNullable<typeof t> => t !== null)
      }

      return json({ porLista })
    }

    /* --------------------------------------------------------- generos --- */
    if (accion === 'generos') {
      const token = await tokenDe(admin, userId)
      const ids: string[] = (Array.isArray(cuerpo.artistas) ? cuerpo.artistas : [])
        .filter((i: unknown) => typeof i === 'string' && i)
        .slice(0, 500)

      const generos: Record<string, string[]> = {}
      for (let i = 0; i < ids.length; i += 50) {
        const lote = ids.slice(i, i + 50)
        const res = await spotify<{
          artists: ({ id: string; genres?: string[] } | null)[]
        }>(token, `/artists?ids=${lote.join(',')}`)
        ;(res.artists ?? []).forEach((a) => {
          if (a?.id) generos[a.id] = a.genres ?? []
        })
      }
      return json({ generos })
    }

    /* -------------------------------------------------- crear-playlist --- */
    if (accion === 'crear-playlist') {
      const token = await tokenDe(admin, userId)
      const nombre =
        typeof cuerpo.nombre === 'string' && cuerpo.nombre.trim()
          ? cuerpo.nombre.trim().slice(0, 100)
          : 'Banda sonora del rodillo'
      const descripcion =
        typeof cuerpo.descripcion === 'string'
          ? cuerpo.descripcion.slice(0, 300)
          : ''
      const temas: string[] = (Array.isArray(cuerpo.temas) ? cuerpo.temas : [])
        .filter((i: unknown) => typeof i === 'string' && i)
        .slice(0, 500)

      if (!temas.length) {
        return json({ error: 'No hay canciones que añadir' }, 400)
      }

      const { data: fila } = await admin
        .from('spotify_cuentas')
        .select('spotify_id')
        .eq('user_id', userId)
        .maybeSingle()
      const spotifyId = (fila as { spotify_id?: string } | null)?.spotify_id
      if (!spotifyId) return json({ error: 'Todavía no has conectado Spotify' }, 400)

      const lista = await spotify<{ id: string; external_urls?: { spotify?: string } }>(
        token,
        `/users/${encodeURIComponent(spotifyId)}/playlists`,
        {
          method: 'POST',
          body: JSON.stringify({ name: nombre, public: false, description: descripcion }),
        },
      )

      // Spotify acepta 100 canciones por petición.
      for (let i = 0; i < temas.length; i += 100) {
        await spotify(token, `/playlists/${lista.id}/tracks`, {
          method: 'POST',
          body: JSON.stringify({
            uris: temas.slice(i, i + 100).map((id) => `spotify:track:${id}`),
          }),
        })
      }

      return json({
        playlist_id: lista.id,
        url: lista.external_urls?.spotify ?? `https://open.spotify.com/playlist/${lista.id}`,
        anadidas: temas.length,
      })
    }

    /* ----------------------------------------------------- desconectar --- */
    if (accion === 'desconectar') {
      await admin.from('spotify_cuentas').delete().eq('user_id', userId)
      return json({ ok: true })
    }

    return json({ error: 'Acción desconocida' }, 400)
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : 'Error inesperado' }, 400)
  }
})
