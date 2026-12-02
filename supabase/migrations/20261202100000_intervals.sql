-- Los entrenamientos de bici dejan de salir del plan en PDF y se traen de
-- Intervals.icu, que es donde se los cuelga su entrenador.
--
-- El plan en PDF se queda como está para el gimnasio y el remo. Esto solo añade
-- una tabla: dónde guardar la clave de la API de Intervals.icu.
--
-- La clave va aquí y no en el navegador por lo mismo que los tokens de Strava y
-- de Spotify: da acceso a toda su cuenta de Intervals.icu, así que la lee solo
-- la función del servidor. Al navegador se le quita el permiso sobre esa
-- columna y se le dejan las demás, que son las que pinta la pantalla.

create table if not exists public.intervals_cuentas (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  -- id del atleta en Intervals.icu
  atleta_id  text not null,
  nombre     text not null default '',
  api_key    text not null,
  -- su FTP en vatios, para los entrenos que vienen en vatios en vez de en %
  ftp        int,
  created_at timestamptz not null default now()
);

alter table public.intervals_cuentas enable row level security;

-- La escribe solo la función (con la clave de servicio, que se salta RLS).
-- Desde la app se puede mirar y desconectar, nada más.
drop policy if exists propietario_select_intervals_cuentas on public.intervals_cuentas;
create policy propietario_select_intervals_cuentas on public.intervals_cuentas
  for select using (user_id = auth.uid());

drop policy if exists propietario_delete_intervals_cuentas on public.intervals_cuentas;
create policy propietario_delete_intervals_cuentas on public.intervals_cuentas
  for delete using (user_id = auth.uid());

/* ------------------------------------------- la clave no sale de aquí */
revoke select on public.intervals_cuentas from anon, authenticated;
grant select (user_id, atleta_id, nombre, ftp, created_at)
  on public.intervals_cuentas to authenticated;
grant delete on public.intervals_cuentas to authenticated;
