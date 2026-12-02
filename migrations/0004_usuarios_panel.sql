-- Usuarios del panel (/admin/) con contraseña propia, además de ADMIN_KEY.
-- Se dan de alta solos con una invitación de un solo uso (POST /api/agencia/alta).
-- Solo se guarda el hash (SHA-256 con sal) de la contraseña y de la invitación.

CREATE TABLE IF NOT EXISTS panel_usuarios (
  nombre      TEXT PRIMARY KEY,
  sal         TEXT NOT NULL,
  hash        TEXT NOT NULL,
  creado      TEXT NOT NULL DEFAULT (datetime('now')),
  ultimo_uso  TEXT
);

CREATE TABLE IF NOT EXISTS panel_invitaciones (
  hash    TEXT PRIMARY KEY,
  nombre  TEXT NOT NULL,
  vence   TEXT NOT NULL,
  usada   TEXT
);
