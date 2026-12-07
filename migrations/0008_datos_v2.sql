-- Panel v2: todo lo que dan las APIs de Instagram y de Meta Ads (ver metricas_panel.py del repo de publicación).

/* --- Instagram ---------------------------------------------------------------- */

-- Publicaciones: métricas que faltaban (verificadas con la API v27 el 07/12/2026).
ALTER TABLE publicaciones ADD COLUMN media_type TEXT;          -- VIDEO | IMAGE | CAROUSEL_ALBUM
ALTER TABLE publicaciones ADD COLUMN hijos INTEGER;            -- piezas del carrusel
ALTER TABLE publicaciones ADD COLUMN skip_rate REAL;           -- reels: % de vistas que se van en los primeros 3 s
ALTER TABLE publicaciones ADD COLUMN ret_total_ms INTEGER;     -- reels: tiempo total visto (todas las vistas)
ALTER TABLE publicaciones ADD COLUMN duracion_s REAL;          -- reels: duración del video (ffprobe)
ALTER TABLE publicaciones ADD COLUMN follows INTEGER;          -- feed: seguidores que trajo
ALTER TABLE publicaciones ADD COLUMN visitas_perfil INTEGER;   -- feed
ALTER TABLE publicaciones ADD COLUMN actividad_perfil INTEGER; -- feed: toques en el perfil después de verla
ALTER TABLE publicaciones ADD COLUMN vistas_1d INTEGER;        -- vistas a 1, 3 y 30 días (de publicacion_dia)
ALTER TABLE publicaciones ADD COLUMN vistas_3d INTEGER;
ALTER TABLE publicaciones ADD COLUMN vistas_30d INTEGER;
CREATE INDEX IF NOT EXISTS publicaciones_fecha ON publicaciones (fecha);

-- Una foto por publicación y por día de medición: curva de crecimiento y vistas a N días.
CREATE TABLE IF NOT EXISTS publicacion_dia (
  id TEXT NOT NULL,
  fecha TEXT NOT NULL,                  -- día de la medición (Argentina)
  edad_h REAL,                          -- horas desde que se publicó
  vistas INTEGER, alcance INTEGER, likes INTEGER, comentarios INTEGER, compartidos INTEGER, guardados INTEGER,
  interacciones INTEGER, ret_ms INTEGER, skip_rate REAL,
  PRIMARY KEY (id, fecha)
);

-- Historias (duran 24 h: se miden varias veces por día mientras están activas).
CREATE TABLE IF NOT EXISTS historias (
  id TEXT PRIMARY KEY,
  cliente TEXT NOT NULL,
  cuenta TEXT,
  fecha TEXT,
  media_type TEXT,
  link TEXT,
  vistas INTEGER, alcance INTEGER, respuestas INTEGER, compartidos INTEGER, follows INTEGER,
  visitas_perfil INTEGER, interacciones INTEGER,
  taps_adelante INTEGER, taps_atras INTEGER, salidas INTEGER, siguiente INTEGER,
  actualizado TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS historias_cliente ON historias (cliente, fecha);

-- Cuenta: alcance y vistas de seguidores y de no seguidores.
ALTER TABLE ig_dia ADD COLUMN alcance_seguidores INTEGER;
ALTER TABLE ig_dia ADD COLUMN alcance_no_seguidores INTEGER;
ALTER TABLE ig_dia ADD COLUMN vistas_seguidores INTEGER;
ALTER TABLE ig_dia ADD COLUMN vistas_no_seguidores INTEGER;

-- Demografía de los seguidores (una vez por semana).
CREATE TABLE IF NOT EXISTS ig_demografia (
  cuenta TEXT NOT NULL,
  cliente TEXT NOT NULL,
  fecha TEXT NOT NULL,
  dimension TEXT NOT NULL,              -- age | gender | city | country
  valor TEXT NOT NULL,
  cantidad INTEGER,
  PRIMARY KEY (cuenta, fecha, dimension, valor)
);

/* --- Meta Ads ----------------------------------------------------------------- */

ALTER TABLE ads_dia ADD COLUMN alcance INTEGER;
ALTER TABLE ads_dia ADD COLUMN frecuencia REAL;
ALTER TABLE ads_dia ADD COLUMN cpm REAL;
ALTER TABLE ads_dia ADD COLUMN cpc REAL;
ALTER TABLE ads_dia ADD COLUMN ctr REAL;
ALTER TABLE ads_dia ADD COLUMN p25 INTEGER;
ALTER TABLE ads_dia ADD COLUMN p50 INTEGER;
ALTER TABLE ads_dia ADD COLUMN p75 INTEGER;
ALTER TABLE ads_dia ADD COLUMN p95 INTEGER;
ALTER TABLE ads_dia ADD COLUMN thruplays INTEGER;
ALTER TABLE ads_dia ADD COLUMN tiempo_medio_s REAL;
ALTER TABLE ads_dia ADD COLUMN rank_calidad TEXT;
ALTER TABLE ads_dia ADD COLUMN rank_interaccion TEXT;
ALTER TABLE ads_dia ADD COLUMN rank_conversion TEXT;
ALTER TABLE ads_dia ADD COLUMN acciones TEXT;            -- JSON {action_type: valor}

-- Curva de retención de cada anuncio, de toda su vida (video_play_curve_actions y p25 a p100).
CREATE TABLE IF NOT EXISTS ads_curva (
  ad_id TEXT PRIMARY KEY,
  cliente TEXT NOT NULL,
  curva TEXT,                           -- JSON: % de las reproducciones que sigue viendo en cada punto
  impresiones INTEGER, plays3s INTEGER, p25 INTEGER, p50 INTEGER, p75 INTEGER, p95 INTEGER, p100 INTEGER,
  thruplays INTEGER, tiempo_medio_s REAL, gasto REAL,
  actualizado TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Datos del anuncio y de su creativo: video, publicación de Instagram que usa, texto.
CREATE TABLE IF NOT EXISTS ads_anuncio (
  ad_id TEXT PRIMARY KEY,
  cliente TEXT NOT NULL,
  nombre TEXT,
  estado TEXT,
  creative_id TEXT,
  video_id TEXT,
  duracion_s REAL,
  ig_media_id TEXT,                     -- effective_instagram_media_id: une el anuncio con el reel orgánico
  permalink TEXT,
  titulo TEXT,
  texto TEXT,
  actualizado TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ads_anuncio_media ON ads_anuncio (ig_media_id);

-- Desglose semanal del gasto por edad/género y por ubicación.
CREATE TABLE IF NOT EXISTS ads_desglose (
  cliente TEXT NOT NULL,
  semana TEXT NOT NULL,                 -- lunes
  dimension TEXT NOT NULL,              -- edad_genero | ubicacion
  valor TEXT NOT NULL,
  gasto REAL, impresiones INTEGER, alcance INTEGER, resultados REAL, clics INTEGER,
  PRIMARY KEY (cliente, semana, dimension, valor)
);
