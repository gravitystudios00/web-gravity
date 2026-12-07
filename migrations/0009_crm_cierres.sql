-- Panel v2: asistencia marcada a mano, cierres de tratamiento con monto, y moneda de las cuentas de anuncios.

-- Asistencia: la marca el equipo o el cliente en el CRM. Gana sobre no_show (del bot) y sobre la hora.
-- La sincronización del bot no la pisa (no está en su UPDATE).
ALTER TABLE bot_cita ADD COLUMN asistencia TEXT;        -- asistio | no_vino
ALTER TABLE bot_cita ADD COLUMN asistencia_por TEXT;    -- usuario del panel
ALTER TABLE bot_cita ADD COLUMN asistencia_at TEXT;

-- Resultado comercial de cada persona: cerró (con tratamiento y monto), no cerró (con motivo) o en proceso.
-- Una persona puede tener varios (vuelve por otro tratamiento).
CREATE TABLE IF NOT EXISTS crm_cierre (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  persona_id INTEGER NOT NULL,
  cliente TEXT NOT NULL,
  resultado TEXT NOT NULL,              -- cerro | no_cerro | en_proceso
  tratamiento TEXT,
  monto REAL,
  moneda TEXT,
  fecha TEXT,                           -- AAAA-MM-DD
  motivo TEXT,                          -- si no cerró: precio | lo_piensa | miedo | otro_lugar | no_califica | otro
  nota TEXT,
  creado_por TEXT,
  creado TEXT NOT NULL DEFAULT (datetime('now')),
  actualizado TEXT
);
CREATE INDEX IF NOT EXISTS crm_cierre_persona ON crm_cierre (persona_id);
CREATE INDEX IF NOT EXISTS crm_cierre_cliente ON crm_cierre (cliente, fecha);

-- Moneda de la cuenta de anuncios (account_currency), para calcular el retorno solo si coincide con la de las ventas.
ALTER TABLE ads_dia ADD COLUMN moneda TEXT;

-- Caro: Meta ya deja leer su cuenta de anuncios (asignada a "Servidor n8n" el 03/12/2026).
UPDATE clientes SET tiene = '["ads_api"]' WHERE slug = 'caro' AND tiene = '[]';

-- Moneda de las ventas y lista inicial de tratamientos (editable desde el panel).
UPDATE clientes SET config = json_set(config,
  '$.moneda_ventas', 'COP',
  '$.tratamientos', json('["Diseño de sonrisa","Carillas","Coronas","Blanqueamiento","Ortodoncia","Alineadores","Implantes","Rehabilitación","Limpieza","Otro"]'))
  WHERE slug = 'caro';
UPDATE clientes SET config = json_set(config,
  '$.moneda_ventas', 'ARS',
  '$.tratamientos', json('["Abdominoplastia","Lipoescultura","Rinoplastia","Aumento mamario","Mastopexia","Reducción mamaria","Botox","Ácido hialurónico","Otro"]'))
  WHERE slug = 'guille';
UPDATE clientes SET config = json_set(config,
  '$.moneda_ventas', 'USD',
  '$.tratamientos', json('["Sistema completo","Anuncios","Contenido","Bot","Otro"]'))
  WHERE slug = 'gravity';

-- Usuarios por cliente: NULL = equipo de Gravity (ve todo); un slug = solo ese cliente.
ALTER TABLE panel_usuarios ADD COLUMN cliente TEXT;
ALTER TABLE panel_invitaciones ADD COLUMN cliente TEXT;
