// Conexión con Intervals.icu, de donde su entrenador le cuelga los entrenos de
// bici. La clave de la API nunca pasa por el navegador: da acceso a toda la
// cuenta, así que vive aquí.
//
// Acciones:
//   guardar-clave → comprueba la clave contra Intervals.icu y la guarda
//   sesiones      → los entrenos de bici del calendario entre dos fechas
//   pasos         → los pasos de un entreno concreto (workout_doc)
//   desconectar   → borra la clave

import { createClient } from 'npm:@supabase/supabase-js@2'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers':
    'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

const API = 'https://intervals.icu/api/v1'

/**
 * Intervals.icu está detrás de Cloudflare, que mira con malos ojos a los
 * clientes que no parecen un navegador. Se manda un nombre de cliente
 * genérico: ni el nombre ni el correo del usuario salen de aquí.
 */
const AGENTE = 'Mozilla/5.0 (compatible; EntrenamientoAsistido/1.0)'

/**
 * Qué cuenta como bici. Se mira por trozos y sin distinguir mayúsculas, no
 * contra una lista cerrada: Intervals.icu admite deportes que no están en
 * ninguna lista mía, y descartar un entreno por no reconocer su nombre deja al
 * usuario mirando una lista vacía sin saber por qué.
 */
function esBici(tipo: string): boolean {
  return /ride|bike|cycl|velo|spin|turbo|rodillo/i.test(tipo)
}

interface Cuenta {
  user_id: string
  atleta_id: string
  nombre: string
  api_key: string
  ftp: number | null
}

type Admin = ReturnType<typeof createClient>

/** La API usa autenticación básica: el usuario es literalmente "API_KEY". */
function cabeceraBasica(clave: string): string {
  return `Basic ${btoa(`API_KEY:${clave}`)}`
}

async function intervals<T>(clave: string, ruta: string): Promise<T> {
  const res = await fetch(`${API}${ruta}`, {
    headers: {
      Authorization: cabeceraBasica(clave),
      Accept: 'application/json',
      'User-Agent': AGENTE,
    },
  })

  if (res.status === 401 || res.status === 403) {
    throw new Error('Intervals.icu no acepta la clave. Vuelve a copiarla desde sus ajustes.')
  }
  if (res.status === 429) {
    const esperar = res.headers.get('Retry-After')
    throw new Error(
      `Intervals.icu pide esperar${esperar ? ` ${esperar} segundos` : ' un momento'}.`,
    )
  }
  if (!res.ok) {
    throw new Error(`Intervals.icu ha respondido ${res.status}`)
  }
  return (await res.json()) as T
}

async function cuentaDe(admin: Admin, userId: string): Promise<Cuenta> {
  const { data } = await admin
    .from('intervals_cuentas')
    .select('*')
    .eq('user_id', userId)
    .maybeSingle()
  const cuenta = data as Cuenta | null
  if (!cuenta) throw new Error('Todavía no has conectado Intervals.icu')
  return cuenta
}

interface EventoIntervals {
  id: number
  start_date_local?: string
  end_date_local?: string
  category?: string
  name?: string
  description?: string
  type?: string
  moving_time?: number
  icu_ftp?: number
  workout_doc?: { steps?: unknown[]; duration?: number } | null
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  const json = (cuerpo: unknown, status = 200) =>
    new Response(JSON.stringify(cuerpo), {
      status,
      headers: { ...CORS, 'Content-Type': 'application/json' },
    })

  try {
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

    // La clave de Intervals.icu no pasa por RLS: la gestiona solo esta función.
    const admin = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
      { auth: { persistSession: false } },
    )

    const cuerpo = await req.json()
    const accion = cuerpo.accion

    /* --------------------------------------------------- guardar-clave --- */
    if (accion === 'guardar-clave') {
      const clave = typeof cuerpo.clave === 'string' ? cuerpo.clave.trim() : ''
      if (!clave) return json({ error: 'Falta la clave' }, 400)

      // Se comprueba antes de guardarla: más vale decirlo ahora que al primer uso.
      const atleta = await intervals<{
        id?: string | number
        name?: string
        icu_ftp?: number
      }>(clave, '/athlete/0')

      const atletaId = String(atleta.id ?? '0')
      await admin.from('intervals_cuentas').upsert({
        user_id: userId,
        atleta_id: atletaId,
        nombre: atleta.name ?? '',
        api_key: clave,
        ftp: atleta.icu_ftp ?? null,
      })

      return json({
        nombre: atleta.name ?? atletaId,
        ftp: atleta.icu_ftp ?? null,
      })
    }

    /* -------------------------------------------------------- sesiones --- */
    if (accion === 'sesiones') {
      const cuenta = await cuentaDe(admin, userId)
      const fecha = (v: unknown, pordefecto: string) =>
        typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : pordefecto

      const hoy = new Date()
      const dia = (desplazamiento: number) =>
        new Date(hoy.getTime() + desplazamiento * 86400000)
          .toISOString()
          .slice(0, 10)

      const desde = fecha(cuerpo.desde, dia(-7))
      const hasta = fecha(cuerpo.hasta, dia(28))

      const eventos = await intervals<EventoIntervals[]>(
        cuenta.api_key,
        `/athlete/0/events?oldest=${desde}&newest=${hasta}`,
      )

      const todos = eventos ?? []

      // Un entreno planificado es lo que viene marcado como tal o lo que trae
      // pasos. Nada más: NO se exige que el deporte sea de bici, porque si el
      // entrenador lo cuelga con otro nombre el entreno desaparecería sin
      // explicación. Si no es de bici se marca y que decida él.
      const planificados = todos.filter(
        (e) =>
          e &&
          (e.category === 'WORKOUT' ||
            (Array.isArray(e.workout_doc?.steps) &&
              e.workout_doc!.steps!.length > 0)),
      )

      const sesiones = planificados
        .map((e) => ({
          id: e.id,
          fecha: (e.start_date_local ?? '').slice(0, 10),
          nombre: e.name ?? 'Entreno',
          tipo: e.type ?? '',
          segundos: e.moving_time ?? e.workout_doc?.duration ?? 0,
          // si no trae pasos, no se puede repartir la música por bloques
          con_pasos: Array.isArray(e.workout_doc?.steps)
            ? e.workout_doc!.steps!.length > 0
            : false,
          es_bici: esBici(e.type ?? ''),
        }))
        .sort((a, b) => a.fecha.localeCompare(b.fecha))

      // Con qué se quedó fuera, para poder decirlo en pantalla en vez de
      // enseñar una lista vacía y callar.
      const unicos = (xs: (string | undefined)[]) =>
        [...new Set(xs.map((x) => x || '(sin dato)'))].slice(0, 8)

      return json({
        sesiones,
        ftp: cuenta.ftp,
        rango: { desde, hasta },
        descartados: {
          total: todos.length - planificados.length,
          categorias: unicos(
            todos
              .filter((e) => !planificados.includes(e))
              .map((e) => e?.category),
          ),
        },
      })
    }

    /* ----------------------------------------------------------- pasos --- */
    if (accion === 'pasos') {
      const cuenta = await cuentaDe(admin, userId)
      const id = cuerpo.evento
      if (typeof id !== 'number' && typeof id !== 'string') {
        return json({ error: 'Falta el entreno' }, 400)
      }

      const evento = await intervals<EventoIntervals>(
        cuenta.api_key,
        `/athlete/0/events/${encodeURIComponent(String(id))}`,
      )

      const pasos = evento.workout_doc?.steps
      if (!Array.isArray(pasos) || pasos.length === 0) {
        return json(
          {
            error:
              'Ese entreno no trae los pasos. Ábrelo una vez en Intervals.icu y vuelve a probar.',
          },
          400,
        )
      }

      return json({
        nombre: evento.name ?? 'Entreno',
        fecha: (evento.start_date_local ?? '').slice(0, 10),
        doc: evento.workout_doc,
        ftp: evento.icu_ftp ?? cuenta.ftp,
      })
    }

    /* ----------------------------------------------------- desconectar --- */
    if (accion === 'desconectar') {
      await admin.from('intervals_cuentas').delete().eq('user_id', userId)
      return json({ ok: true })
    }

    return json({ error: 'Acción desconocida' }, 400)
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : 'Error inesperado' }, 400)
  }
})
