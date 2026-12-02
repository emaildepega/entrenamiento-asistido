import { useEffect, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { AlertTriangle } from 'lucide-react'
import { toast } from 'sonner'
import { Boton, Cargando, Tarjeta } from '@/components/ui'
import { completarConexion, testigoValido } from '@/lib/spotify'

/**
 * Aterrizaje de vuelta de Spotify. No se enseña casi nada: se canjea el código
 * y se vuelve a la banda sonora, que es de donde se salió.
 */
export default function SpotifyVuelta() {
  const [params] = useSearchParams()
  const navegar = useNavigate()
  const [error, setError] = useState<string | null>(null)
  const yaVa = useRef(false)

  useEffect(() => {
    // El código de Spotify solo sirve una vez: en desarrollo React monta los
    // efectos dos veces y el segundo intento fallaría.
    if (yaVa.current) return
    yaVa.current = true

    const code = params.get('code')
    const negado = params.get('error')

    if (negado) {
      setError('No le has dado permiso a la app, así que no hay nada conectado.')
      return
    }
    if (!code) {
      setError('Spotify no ha devuelto ningún código. Vuelve a intentarlo.')
      return
    }
    if (!testigoValido(params.get('state'))) {
      setError(
        'La vuelta de Spotify no cuadra con la salida. Empieza otra vez desde la banda sonora.',
      )
      return
    }

    void completarConexion(code)
      .then(({ nombre, premium }) => {
        toast.success(`Spotify conectado${nombre ? ` como ${nombre}` : ''}`, {
          description: premium
            ? 'Cuenta Premium.'
            : 'Cuenta gratuita: la lista se crea igual, con anuncios al escucharla.',
        })
        navegar('/banda-sonora', { replace: true })
      })
      .catch((e: unknown) => {
        setError(e instanceof Error ? e.message : 'No se ha podido conectar')
      })
  }, [params, navegar])

  if (error) {
    return (
      <Tarjeta className="mt-10 flex gap-3 border-amber-500/40 bg-amber-500/10">
        <AlertTriangle size={20} className="mt-0.5 shrink-0 text-amber-400" />
        <div>
          <p className="font-bold">No se ha conectado con Spotify</p>
          <p className="mt-1 text-sm text-[var(--color-suave)]">{error}</p>
          <Boton
            variante="secundario"
            className="mt-3"
            onClick={() => navegar('/banda-sonora', { replace: true })}
          >
            Volver a la banda sonora
          </Boton>
        </div>
      </Tarjeta>
    )
  }

  return <Cargando texto="Conectando con Spotify…" />
}
