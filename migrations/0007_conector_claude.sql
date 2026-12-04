-- Conector de Claude (worker/mcp.js): OAuth 2.1 propio para el servidor MCP del panel.
-- Clientes registrados por Claude (registro dinámico). Solo redirects de Claude o localhost.
CREATE TABLE IF NOT EXISTS mcp_cliente (
  client_id TEXT PRIMARY KEY,
  nombre TEXT,
  redirect_uris TEXT NOT NULL,
  creado TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS mcp_cliente_creado ON mcp_cliente (creado);
-- Códigos de autorización: hasheados, 5 minutos, un solo uso, con el desafío PKCE.
CREATE TABLE IF NOT EXISTS mcp_codigo (
  hash TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  usuario TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  challenge TEXT NOT NULL,
  vence TEXT NOT NULL,
  usado TEXT
);
-- Tokens de acceso (8 h) y de refresco (60 días), hasheados. Revocar: DELETE por usuario.
CREATE TABLE IF NOT EXISTS mcp_token (
  hash TEXT PRIMARY KEY,
  tipo TEXT NOT NULL,
  usuario TEXT NOT NULL,
  client_id TEXT NOT NULL,
  vence TEXT NOT NULL,
  creado TEXT NOT NULL DEFAULT (datetime('now')),
  revocado TEXT,
  ultimo_uso TEXT
);
CREATE INDEX IF NOT EXISTS mcp_token_usuario ON mcp_token (usuario);
-- Cada consulta que hace Claude.
CREATE TABLE IF NOT EXISTS mcp_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL DEFAULT (datetime('now')),
  usuario TEXT NOT NULL,
  herramienta TEXT NOT NULL,
  args TEXT,
  ms INTEGER,
  ok INTEGER
);
CREATE INDEX IF NOT EXISTS mcp_log_at ON mcp_log (at);
