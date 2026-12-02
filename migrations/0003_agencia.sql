-- Super panel de la agencia (/admin/): métricas de Gravity y de cada cliente
-- (Instagram, anuncios, bot, web) y un CRM con una persona por perfil.
-- Aplicar:  npx.cmd wrangler d1 migrations apply gravity-recurso --remote
--
-- Los datos de afuera llegan empujados a /api/ingesta/* (clave INGESTA_KEY):
--   bot     n8n del servidor, cada 10 min (copia de las tablas de los bots, sin la charla)
--   social  GitHub Actions del repo de publicación, una vez por día (IG, Notion, Zernio, Meta Ads)

CREATE TABLE clientes (
  slug TEXT PRIMARY KEY,
  nombre TEXT NOT NULL,
  orden INTEGER NOT NULL DEFAULT 0,
  zona TEXT NOT NULL DEFAULT 'America/Argentina/Buenos_Aires',
  moneda TEXT NOT NULL DEFAULT 'USD',
  tiene TEXT NOT NULL DEFAULT '[]',     -- JSON: web, ads_api, tiktok, youtube
  config TEXT NOT NULL DEFAULT '{}'     -- JSON: nombres de fases, etiquetas de calificado/agenda…
);
INSERT INTO clientes (slug, nombre, orden, zona, tiene, config) VALUES
 ('gravity', 'Gravity', 1, 'America/Argentina/Buenos_Aires', '["web","ads_api","tiktok","youtube"]',
  '{"fases":["Nuevo","Problema","Intentos","Fuente","Instagram","Fin"],"calificado":2,"listo":["web_eligio_horario"],"agenda":"Llamada de diagnóstico","chatwoot":2}'),
 ('caro', 'Caro', 2, 'America/Bogota', '[]',
  '{"fases":["Nuevo","Apertura","Situación","Intentos","Invitación","Agenda"],"calificado":2,"listo":["quiere_agendar","listo_agendar"],"agenda":"Valoración","chatwoot":3}'),
 ('guille', 'Guille', 3, 'America/Argentina/Cordoba', '["ads_api","tiktok"]',
  '{"fases":["Nuevo","Apertura","Situación","Intentos","Invitación","Agenda"],"calificado":2,"listo":["quiere_consulta","listo_agendar"],"agenda":"Consulta","chatwoot":4}');

-- Estado de cada ingesta (cursor del bot y última vez que llegó cada cosa).
CREATE TABLE ingestas (
  clave TEXT PRIMARY KEY,               -- bot | social:ig_dia | social:publicaciones | …
  ultima TEXT NOT NULL DEFAULT (datetime('now')),
  cursor TEXT,
  filas INTEGER NOT NULL DEFAULT 0
);

/* --- Redes ------------------------------------------------------------------ */

CREATE TABLE ig_dia (
  cliente TEXT NOT NULL,
  cuenta TEXT NOT NULL,                 -- slug del repo de publicación (gravity, gravity_clinicas, caro…)
  fecha TEXT NOT NULL,                  -- AAAA-MM-DD
  seguidores INTEGER, alcance INTEGER, vistas INTEGER, cuentas_interactuaron INTEGER,
  interacciones INTEGER, visitas_perfil INTEGER, clics_web INTEGER, seguidores_nuevos INTEGER,
  PRIMARY KEY (cuenta, fecha)
);
CREATE INDEX ig_dia_cliente ON ig_dia (cliente, fecha);

CREATE TABLE publicaciones (
  id TEXT PRIMARY KEY,                  -- media id de IG o post id de Zernio
  cliente TEXT NOT NULL,
  cuenta TEXT,
  plataforma TEXT NOT NULL,             -- instagram | tiktok | youtube
  tipo TEXT,                            -- REELS | FEED | STORY | VIDEO
  fecha TEXT,
  link TEXT, texto TEXT,
  vistas INTEGER, alcance INTEGER, likes INTEGER, comentarios INTEGER, compartidos INTEGER,
  guardados INTEGER, interacciones INTEGER,
  ret_ms INTEGER,                       -- tiempo medio de reproducción (reels)
  completitud REAL,                     -- TikTok/YouTube
  ig_id TEXT,                           -- el mismo video en Instagram (TikTok/YouTube)
  -- Vistas a los 7 días de publicado (para comparar piezas a la misma edad).
  vistas_7d INTEGER,
  actualizado TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX publicaciones_cliente ON publicaciones (cliente, plataforma, fecha);

CREATE TABLE creativos (
  id TEXT PRIMARY KEY,                  -- page id de Notion (Planificador), sin guiones
  cliente TEXT NOT NULL,
  titulo TEXT NOT NULL,
  clave TEXT NOT NULL,                  -- título normalizado (para cruzar con el nombre del anuncio)
  url TEXT, formato TEXT, org_anun TEXT, angulo TEXT, fecha_pub TEXT
);
CREATE INDEX creativos_clave ON creativos (cliente, clave);

CREATE TABLE trials (
  id TEXT PRIMARY KEY,                  -- page id de Notion (base de Trials)
  cliente TEXT NOT NULL,
  titulo TEXT,
  ig_media_id TEXT,
  creativo_id TEXT,
  vistas INTEGER,
  ganadora INTEGER NOT NULL DEFAULT 0,
  patron TEXT,
  publicado TEXT
);
CREATE INDEX trials_creativo ON trials (cliente, creativo_id);

/* --- Anuncios (Meta Ads, por anuncio y por día) ------------------------------- */

CREATE TABLE ads_dia (
  ad_id TEXT NOT NULL,
  fecha TEXT NOT NULL,
  cliente TEXT NOT NULL,
  nombre TEXT, campana TEXT, conjunto TEXT, objetivo TEXT,
  creativo_clave TEXT,                  -- nombre sin "AD0X - " ni " - Copia", normalizado
  gasto REAL, impresiones INTEGER, resultados REAL, tipo_resultado TEXT,
  leads INTEGER, mensajes INTEGER, plays3s INTEGER, p100 INTEGER, clics INTEGER,
  PRIMARY KEY (ad_id, fecha)
);
CREATE INDEX ads_dia_cliente ON ads_dia (cliente, fecha);

-- Enlace manual de un creativo_clave que no coincidió con ningún título de Notion.
CREATE TABLE ads_creativo (
  cliente TEXT NOT NULL,
  creativo_clave TEXT NOT NULL,
  creativo_id TEXT NOT NULL,
  PRIMARY KEY (cliente, creativo_clave)
);

/* --- Bots (copia de las tablas del servidor, sin la charla) ------------------- */

CREATE TABLE bot_contacto (
  cliente TEXT NOT NULL,
  contacto TEXT NOT NULL,               -- teléfono (+549…) o ig:<id de Instagram>
  canal TEXT NOT NULL,                  -- wa | ig
  nombre TEXT,
  usuario_ig TEXT,
  origen TEXT,
  fase INTEGER NOT NULL DEFAULT 0,      -- 0 a 5 (índice de config.fases del cliente)
  fase_txt TEXT,
  modo TEXT,                            -- bot | humano | listo | cerrado | silencio
  etiquetas TEXT NOT NULL DEFAULT '[]', -- JSON
  anuncio_id TEXT, anuncio_texto TEXT,
  agendada_at TEXT,
  cita_estado TEXT, cita_inicio TEXT,
  servicio TEXT,
  web_id TEXT,                          -- Gravity: código ?cw= del link a la web
  conversacion_id INTEGER,
  datos TEXT NOT NULL DEFAULT '{}',     -- JSON: respuestas del bot (motivo, ciudad, cobertura…)
  creado TEXT, actualizado TEXT,
  ultimo_cliente_at TEXT, ultimo_bot_at TEXT, ultimo_humano_at TEXT,
  PRIMARY KEY (cliente, contacto)
);
CREATE INDEX bot_contacto_creado ON bot_contacto (cliente, creado);
CREATE INDEX bot_contacto_anuncio ON bot_contacto (cliente, anuncio_id);
CREATE INDEX bot_contacto_web ON bot_contacto (web_id);

CREATE TABLE bot_cita (
  cliente TEXT NOT NULL,
  id TEXT NOT NULL,                     -- id de bot_citas o uri de Calendly
  contacto TEXT,
  tipo TEXT, origen TEXT, sede TEXT,
  estado TEXT,                          -- reservada · recordada · confirmada · cancelada · pasada · no_vino…
  inicio TEXT, creado TEXT,
  no_show INTEGER NOT NULL DEFAULT 0,
  pago_estado TEXT,
  nombre TEXT, telefono TEXT,           -- Calendly: lo que escribió en el formulario
  PRIMARY KEY (cliente, id)
);
CREATE INDEX bot_cita_contacto ON bot_cita (cliente, contacto);
CREATE INDEX bot_cita_inicio ON bot_cita (cliente, inicio);

CREATE TABLE bot_evento (
  id INTEGER NOT NULL,                  -- id de bot_eventos del servidor
  cliente TEXT NOT NULL,
  contacto TEXT NOT NULL,
  tipo TEXT NOT NULL,                   -- fase · etiquetas · agenda · pase · humano · cita_*
  detalle TEXT,                         -- JSON chico, sin textos de la charla
  at TEXT NOT NULL,
  PRIMARY KEY (cliente, id)
);
CREATE INDEX bot_evento_contacto ON bot_evento (cliente, contacto, at);
CREATE INDEX bot_evento_tipo ON bot_evento (cliente, tipo, at);

CREATE TABLE bot_anuncio (
  anuncio_id TEXT PRIMARY KEY,
  nombre TEXT, campana TEXT
);

/* --- CRM: una persona, todas sus identidades ---------------------------------- */

CREATE TABLE crm_persona (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cliente TEXT NOT NULL,
  nombre TEXT,
  estado TEXT NOT NULL DEFAULT 'nuevo', -- calculado (ver worker/crm.js)
  estado_manual TEXT,                   -- si el equipo lo cambió a mano, gana este
  temperatura TEXT,                     -- caliente | tibio | frio
  nota TEXT,
  creado TEXT NOT NULL DEFAULT (datetime('now')),
  ultima_actividad TEXT,
  unida_a INTEGER                       -- si se unió a otra persona (se puede deshacer)
);
CREATE INDEX crm_persona_cliente ON crm_persona (cliente, ultima_actividad);

CREATE TABLE crm_identidad (
  persona_id INTEGER NOT NULL,
  cliente TEXT NOT NULL,
  tipo TEXT NOT NULL,                   -- wa | ig | tel | email | cw | web (personas.id) | calendly
  valor TEXT NOT NULL,
  persona_original INTEGER,             -- a quién pertenecía antes de una unión (para separar)
  creado TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (cliente, tipo, valor)
);
CREATE INDEX crm_identidad_persona ON crm_identidad (persona_id);

CREATE TABLE crm_sugerencia (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cliente TEXT NOT NULL,
  a INTEGER NOT NULL,
  b INTEGER NOT NULL,
  puntaje REAL,
  razon TEXT,
  estado TEXT NOT NULL DEFAULT 'pendiente', -- pendiente | unida | rechazada
  creado TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (a, b)
);
CREATE INDEX crm_sugerencia_estado ON crm_sugerencia (cliente, estado);
