-- Comentarios de Instagram que respondió el bot con un DM automático (bot_comentarios del servidor).
-- Sirven para medir qué publicación y qué palabra ("yo", "info"…) terminan en agendas.

CREATE TABLE IF NOT EXISTS bot_comentario (
  comment_id    TEXT PRIMARY KEY,
  cliente       TEXT NOT NULL,
  media_id      TEXT,                   -- = publicaciones.id
  usuario       TEXT,                   -- usuario de IG, en minúsculas
  igsid         TEXT,                   -- id del DM: el contacto del bot es "ig:<igsid>"
  palabra       TEXT,                   -- el comentario normalizado (sin tildes, signos ni mayúsculas)
  dm_enviado    INTEGER NOT NULL DEFAULT 0,
  comentado_at  TEXT,
  creado        TEXT
);
CREATE INDEX IF NOT EXISTS bot_comentario_media ON bot_comentario (cliente, media_id);
CREATE INDEX IF NOT EXISTS bot_comentario_igsid ON bot_comentario (cliente, igsid);
CREATE INDEX IF NOT EXISTS bot_comentario_fecha ON bot_comentario (cliente, comentado_at);
