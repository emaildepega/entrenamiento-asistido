import { supabase } from './supabase'
import type { PasoIntervals } from './bandaSonora'

/**
 * Lo que la app sabe de Intervals.icu, donde su entrenador le cuelga los
 * entrenos de bici. La clave de la API vive en la función `intervals` del
 * servidor; desde aquí solo se pide y se lee.
 */

export interface CuentaIntervals {
  atleta_id: string
  nombre: string
  ftp: number | null
}

export interface SesionIntervals {
  id: number
  /** ISO yyyy-mm-dd */
  fecha: string
  nombre: string
  tipo: string
  segundos: number
  /** false si el entreno no trae los pasos; sin ellos no hay bloques */
  con_pasos: boolean
  /** si el deporte parece de bici; no se filtra por esto, solo se avisa */
  es_bici: boolean
}

export interface RespuestaSesiones {
  sesiones: SesionIntervals[]
  ftp: number | null
  rango: { desde: string; hasta: string }
  /** qué había en el calendario que no es un entreno planificado */
  descartados: { total: number; categorias: string[] }
}

export interface EntrenoIntervals {
  nombre: string
  fecha: string
  doc: { steps?: PasoIntervals[] } | null
  ftp: number | null
}

async function llamar<T>(cuerpo: Record<string, unknown>): Promise<T> {
  if (!supabase) throw new Error('Intervals.icu necesita que entres con tu cuenta')
  const { data, error } = await supabase.functions.invoke('intervals', {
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

export async function cuentaIntervals(): Promise<CuentaIntervals | null> {
  if (!supabase) return null
  const { data: auth } = await supabase.auth.getSession()
  const userId = auth.session?.user.id
  if (!userId) return null

  const { data, error } = await supabase
    .from('intervals_cuentas')
    .select('atleta_id, nombre, ftp')
    .eq('user_id', userId)
    .maybeSingle()

  if (error) return null
  return (data as CuentaIntervals | null) ?? null
}

/** Comprueba la clave contra Intervals.icu y la deja guardada en el servidor. */
export async function guardarClaveIntervals(
  clave: string,
): Promise<{ nombre: string; ftp: number | null }> {
  return llamar({ accion: 'guardar-clave', clave })
}

export async function desconectarIntervals(): Promise<void> {
  await llamar({ accion: 'desconectar' })
}

/** Los entrenos del calendario. Por defecto, de hace una semana a un mes. */
export async function sesionesIntervals(
  rango: { desde?: string; hasta?: string } = {},
): Promise<RespuestaSesiones> {
  return llamar({ accion: 'sesiones', ...rango })
}

/** Los pasos de un entreno concreto. */
export async function entrenoIntervals(
  evento: number,
): Promise<EntrenoIntervals> {
  return llamar({ accion: 'pasos', evento })
}
