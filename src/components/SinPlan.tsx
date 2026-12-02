import { Link } from 'react-router-dom'
import { ClipboardList } from 'lucide-react'
import { Boton, Tarjeta } from './ui'

/**
 * Qué enseñar en una pantalla que necesita un plan cuando no hay ninguno.
 *
 * Existe porque Semana y Progreso se quedaban con el «Cargando…» puesto para
 * siempre: su guarda era `if (cargando || !plan)`, así que no distinguían
 * «estoy buscando el plan» de «no hay plan». Desde fuera eso no es una pantalla
 * vacía, es una pantalla rota.
 */
export function SinPlan({ que }: { que: string }) {
  return (
    <Tarjeta className="py-10 text-center">
      <ClipboardList
        className="mx-auto mb-3 text-[var(--color-suave)]"
        size={32}
      />
      <p className="font-semibold">Todavía no tienes ningún plan</p>
      <p className="mx-auto mt-1 max-w-sm text-sm text-[var(--color-suave)]">
        {que}
      </p>
      <Link to="/planes">
        <Boton className="mt-4">Añadir un plan</Boton>
      </Link>
    </Tarjeta>
  )
}
