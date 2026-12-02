-- Banda sonora del rodillo: la música sigue los bloques del entreno, más dura
-- en los intervalos y más suave en las recuperaciones.
--
-- Cuatro tablas nuevas. No se toca nada de lo que ya había.
--
--   spotify_cuentas  la conexión con Spotify. Los tokens se guardan aquí porque
--                    hay que renovarlos cada hora desde el servidor, y igual que
--                    con Strava el navegador NO puede leerlos.
--   musica_listas    qué playlist suya es suave, cuál intermedia y cuál dura.
--   musica_temas     la dureza de cada canción, apuntada una vez y reutilizada.
--                    Spotify dejó de dar BPM y energía a las apps nuevas en
--                    noviembre de 2024, así que esto es la memoria que sustituye
--                    a aquel dato: lo que no viene dado por la lista a la que
--                    pertenece, lo clasifica la IA una sola vez.
--   bandas_sonoras   lo generado para cada sesión, para poder volver a verlo.

/* ------------------------------------------------------------- la conexión */
create table if not exists public.spotify_cuentas (
  user_id       uuid primary key references auth.users (id) on delete cascade,
  spotify_id    text not null,
  nombre        text not null default '',
  -- si la cuenta es Premium se puede además dirigir la reproducción
  premium       boolean not null default false,
  access_token  text not null,
  refresh_token text not null,
  -- cuándo caduca el access_token; se renueva solo antes de usarlo
  expira_en     timestamptz not null,
  scope         text not null default '',
  created_at    timestamptz not null default now()
);

/* -------------------------------------------- qué lista es de qué dureza  */
create table if not exists public.musica_listas (
  user_id     uuid not null references auth.users (id) on delete cascade,
  -- id de la playlist en Spotify
  playlist_id text not null,
  nombre      text not null default '',
  nivel       text not null check (nivel in ('suave', 'medio', 'duro')),
  total_temas int  not null default 0,
  created_at  timestamptz not null default now(),
  primary key (user_id, playlist_id)
);

/* --------------------------------------------------- la dureza por canción */
create table if not exists public.musica_temas (
  user_id      uuid not null references auth.users (id) on delete cascade,
  -- id de la canción en Spotify
  track_id     text not null,
  titulo       text not null default '',
  artista      text not null default '',
  duracion_ms  int  not null,
  nivel        text not null check (nivel in ('suave', 'medio', 'duro')),
  -- 'lista' si la dureza viene de la lista en la que está, 'ia' si la juzgó el
  -- modelo, 'mano' si la cambió él
  origen       text not null default 'lista'
                 check (origen in ('lista', 'ia', 'mano')),
  -- pulsaciones por minuto, cuando se conocen; solo informativo
  bpm          int,
  created_at   timestamptz not null default now(),
  primary key (user_id, track_id)
);

create index if not exists musica_temas_nivel_idx
  on public.musica_temas (user_id, nivel);

/* -------------------------------------------------- lo generado por sesión */
create table if not exists public.bandas_sonoras (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references auth.users (id) on delete cascade,
  -- a qué día del plan acompaña
  fecha         date not null,
  nombre        text not null default '',
  -- los bloques con la dureza ya confirmada, tal como él los dejó
  bloques       jsonb not null default '[]'::jsonb,
  -- las canciones en orden, con el minuto en el que entra cada una
  cortes        jsonb not null default '[]'::jsonb,
  -- la playlist creada en Spotify, si se llegó a crear
  playlist_id   text,
  playlist_url  text,
  created_at    timestamptz not null default now()
);

create index if not exists bandas_sonoras_fecha_idx
  on public.bandas_sonoras (user_id, fecha desc);

/* --------------------------------------------------------------------- RLS */
alter table public.spotify_cuentas enable row level security;
alter table public.musica_listas   enable row level security;
alter table public.musica_temas    enable row level security;
alter table public.bandas_sonoras  enable row level security;

-- La cuenta la escribe solo la función del servidor (con la clave de servicio,
-- que se salta RLS). Desde la app se puede mirar y desconectar, nada más.
drop policy if exists propietario_select_spotify_cuentas on public.spotify_cuentas;
create policy propietario_select_spotify_cuentas on public.spotify_cuentas
  for select using (user_id = auth.uid());

drop policy if exists propietario_delete_spotify_cuentas on public.spotify_cuentas;
create policy propietario_delete_spotify_cuentas on public.spotify_cuentas
  for delete using (user_id = auth.uid());

-- Las otras tres son suyas de principio a fin: las lee y las escribe la app.
drop policy if exists propietario_todo_musica_listas on public.musica_listas;
create policy propietario_todo_musica_listas on public.musica_listas
  for all using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists propietario_todo_musica_temas on public.musica_temas;
create policy propietario_todo_musica_temas on public.musica_temas
  for all using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists propietario_todo_bandas_sonoras on public.bandas_sonoras;
create policy propietario_todo_bandas_sonoras on public.bandas_sonoras
  for all using (user_id = auth.uid()) with check (user_id = auth.uid());

/* ----------------------------------------------- los tokens no salen de aquí */
-- Aunque la fila sea suya, el navegador no tiene por qué ver el token: si
-- alguien se hiciera con la sesión, no se llevaría además el acceso a Spotify.
revoke select on public.spotify_cuentas from anon, authenticated;
grant select (user_id, spotify_id, nombre, premium, scope, created_at)
  on public.spotify_cuentas to authenticated;
grant delete on public.spotify_cuentas to authenticated;
