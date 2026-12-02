import {
  Component,
  Suspense,
  lazy,
  useEffect,
  useRef,
  type ComponentType,
  type ReactNode,
} from 'react'
import { BrowserRouter, Route, Routes, useLocation } from 'react-router-dom'
import { Toaster, toast } from 'sonner'
import { BarraTemporizador } from '@/components/BarraTemporizador'
import { NavInferior } from '@/components/NavInferior'
import { NavLateral } from '@/components/NavLateral'
import { AvisoSinConexion } from '@/components/AvisoSinConexion'
import { Boton, Cargando, Tarjeta } from '@/components/ui'
import { useAuth } from '@/hooks/useAuth'
import { ProveedorTemporizador } from '@/hooks/useTemporizador'
import { sincronizar } from '@/lib/sync'
import { sincronizarAjustes } from '@/hooks/useAjustes'
import { desbloquearAudio } from '@/lib/alarma'
import { sincronizarSiToca } from '@/lib/strava'
import { configuracionRota, errorConfiguracion } from '@/lib/supabase'

/**
 * Cada pantalla se carga aparte, y al publicar una versión nueva los trozos de
 * la anterior desaparecen del servidor. Una pestaña abierta desde antes los
 * sigue pidiendo por su nombre viejo, no los encuentra, y esa pantalla no carga
 * nunca: era lo que pasaba con Semana y Progreso el 02/12/26.
 *
 * Así que si una pantalla no se puede cargar, se recarga la página, que es lo
 * que trae la versión nueva.
 *
 * Se recarga UNA sola vez por pestaña, no una cada tantos segundos: después de
 * recargar ya se está en la última versión, así que si la pantalla sigue sin
 * cargar el problema es otro y recargar en bucle solo lo escondería.
 */
const SELLO_RECARGA = 'ea:recarga-version'

function recargarPorVersionNueva(): boolean {
  try {
    if (sessionStorage.getItem(SELLO_RECARGA)) return false
    sessionStorage.setItem(SELLO_RECARGA, '1')
  } catch {
    // Sin sessionStorage no hay forma de saber si ya se recargó: no se insiste
    return false
  }
  window.location.reload()
  return true
}

function pantalla<P>(cargar: () => Promise<{ default: ComponentType<P> }>) {
  return lazy(() =>
    cargar().catch((error: unknown) => {
      // La recarga no es instantánea: se deja la promesa sin resolver para que
      // no se pinte un error de medio segundo antes de que la página se vaya.
      if (recargarPorVersionNueva()) return new Promise<never>(() => {})
      throw error
    }),
  )
}

/**
 * Si una pantalla se cae, que se caiga ELLA. Sin esto el error sube hasta la
 * raíz y se lleva por delante la app entera, menú incluido: la pantalla no es
 * que saliera mal, es que no salía nada y no había ni por dónde moverse.
 */
class LimiteDePantalla extends Component<
  { children: ReactNode },
  { fallo: boolean }
> {
  state = { fallo: false }

  static getDerivedStateFromError() {
    return { fallo: true }
  }

  render() {
    if (!this.state.fallo) return this.props.children
    return (
      <Tarjeta className="mt-6 border-amber-500/40 bg-amber-500/10">
        <p className="font-bold">Esta pantalla no ha cargado</p>
        <p className="mt-1 text-sm text-[var(--color-suave)]">
          Casi siempre es que hay una versión nueva de la app y esta pestaña
          lleva abierta desde antes. Recargando se arregla.
        </p>
        <Boton
          className="mt-3"
          onClick={() => {
            try {
              sessionStorage.removeItem(SELLO_RECARGA)
            } catch {
              /* da igual: lo que importa es recargar */
            }
            window.location.reload()
          }}
        >
          Recargar
        </Boton>
      </Tarjeta>
    )
  }
}

const Hoy = pantalla(() => import('@/pages/Hoy'))
const Semana = pantalla(() => import('@/pages/Semana'))
const Progreso = pantalla(() => import('@/pages/Progreso'))
const Planes = pantalla(() => import('@/pages/Planes'))
const Ajustes = pantalla(() => import('@/pages/Ajustes'))
const Ejercicio = pantalla(() => import('@/pages/Ejercicio'))
const Historial = pantalla(() => import('@/pages/Historial'))
const PlanDetalle = pantalla(() => import('@/pages/PlanDetalle'))
const Strava = pantalla(() => import('@/pages/Strava'))
const BandaSonora = pantalla(() => import('@/pages/BandaSonora'))
const SpotifyVuelta = pantalla(() => import('@/pages/SpotifyVuelta'))
const Entrar = pantalla(() => import('@/pages/Entrar'))


/**
 * Las pantallas, con su red de seguridad. El límite se reinicia en cada
 * cambio de ruta (de ahí el `key`): sin eso, una pantalla caída dejaría el
 * aviso puesto aunque luego te fueras a otra que funciona.
 */
function Pantallas() {
  const { pathname } = useLocation()
  return (
    <LimiteDePantalla key={pathname}>
      <Suspense fallback={<Cargando />}>
        <Routes>
          <Route path="/" element={<Hoy />} />
          <Route path="/sesion/:fecha" element={<Hoy />} />
          <Route path="/semana" element={<Semana />} />
          <Route path="/progreso" element={<Progreso />} />
          <Route path="/historial" element={<Historial />} />
          <Route path="/planes" element={<Planes />} />
          <Route path="/plan/:id" element={<PlanDetalle />} />
          <Route path="/ajustes" element={<Ajustes />} />
          <Route path="/strava" element={<Strava />} />
          <Route path="/spotify" element={<SpotifyVuelta />} />
          <Route path="/banda-sonora" element={<BandaSonora />} />
          <Route path="/banda-sonora/:fecha" element={<BandaSonora />} />
          <Route path="/ejercicio/:slug" element={<Ejercicio />} />
        </Routes>
      </Suspense>
    </LimiteDePantalla>
  )
}

export default function App() {
  const { cargando, sesion, modoLocal, seAtasco } = useAuth()
  const yaSincronizado = useRef<string | null>(null)

  // Al entrar (y al volver la conexión) se pone al día con la nube
  useEffect(() => {
    const usuario = sesion?.user.id
    if (!usuario || yaSincronizado.current === usuario) return
    yaSincronizado.current = usuario

    void sincronizarAjustes()
    void sincronizarSiToca()
    void sincronizar().then((r) => {
      if (r.errores > 0) {
        toast.warning(
          `${r.errores} cambios no se han podido sincronizar`,
          { description: r.detalle ?? undefined, duration: 10000 },
        )
      }
    })

    const alVolver = () => void sincronizar()
    window.addEventListener('online', alVolver)
    return () => window.removeEventListener('online', alVolver)
  }, [sesion])

  // El navegador del móvil solo deja sonar avisos si el audio se preparó a raíz
  // de un toque del usuario. Se hace con el primero, sea donde sea.
  useEffect(() => {
    const alTocar = () => desbloquearAudio()
    window.addEventListener('pointerdown', alTocar, { once: true })
    window.addEventListener('keydown', alTocar, { once: true })
    return () => {
      window.removeEventListener('pointerdown', alTocar)
      window.removeEventListener('keydown', alTocar)
    }
  }, [])

  // Configuración mal puesta: se dice qué pasa en vez de fallar por dentro
  if (configuracionRota) {
    return (
      <div className="flex min-h-dvh items-center justify-center px-4">
        <div className="w-full max-w-md rounded-2xl border border-amber-500/40 bg-amber-500/10 p-5">
          <h1 className="text-xl font-bold">La conexión no está bien puesta</h1>
          <p className="mt-2 text-sm text-[var(--color-suave)]">
            {errorConfiguracion}
          </p>
          <p className="mt-3 text-sm text-[var(--color-suave)]">
            Se arregla volviendo a poner la variable{' '}
            <code className="rounded bg-black/20 px-1">
              VITE_SUPABASE_ANON_KEY
            </code>{' '}
            en Vercel con el valor completo, y desplegando de nuevo.
          </p>
        </div>
      </div>
    )
  }

  if (cargando) return <Cargando texto="Comprobando la sesión…" />

  if (!modoLocal && !sesion) {
    return (
      <>
        <Suspense fallback={<Cargando />}>
          <Entrar seAtasco={seAtasco} />
        </Suspense>
        <Toaster position="top-center" theme="dark" />
      </>
    )
  }

  return (
    <BrowserRouter>
      <ProveedorTemporizador>
        <AvisoSinConexion />
        <NavLateral />

        {/* Móvil: una columna con navegación abajo. Escritorio: barra lateral.
            El hueco de abajo crece con la barra del temporizador para que
            nunca tape el botón de terminar la sesión. */}
        <main className="min-h-dvh px-4 pt-6 pb-[calc(7rem+var(--alto-temporizador))] md:pb-[calc(3rem+var(--alto-temporizador))] md:pl-60">
          <div className="mx-auto max-w-2xl md:max-w-5xl md:px-6 md:pt-4 xl:max-w-6xl">
            <Pantallas />
          </div>
        </main>

        <BarraTemporizador />

        <div className="md:hidden">
          <NavInferior />
        </div>

        <Toaster
          position="top-center"
          theme="dark"
          toastOptions={{ style: { fontWeight: 600 } }}
        />
      </ProveedorTemporizador>
    </BrowserRouter>
  )
}
