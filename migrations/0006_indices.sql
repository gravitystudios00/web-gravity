-- Índices para no pasarse del límite de lecturas de D1 (5 M filas por día en el plan gratis).
-- Cada uno corresponde a una consulta que recorría la tabla entera (ver `wrangler d1 insights`).

-- Ingesta "ig": UPDATE bot_contacto ... WHERE contacto = ? (no se sabe el cliente).
CREATE INDEX IF NOT EXISTS bot_contacto_contacto ON bot_contacto (contacto);
-- Ingesta "etiquetas_gravity": WHERE cliente = 'gravity' AND conversacion_id = ?.
CREATE INDEX IF NOT EXISTS bot_contacto_conversacion ON bot_contacto (cliente, conversacion_id);
-- Agendados por día y en el período.
CREATE INDEX IF NOT EXISTS bot_contacto_agendada ON bot_contacto (cliente, agendada_at);
-- Pestaña Instagram: publicaciones LEFT JOIN trials ON trials.ig_media_id = publicaciones.id.
CREATE INDEX IF NOT EXISTS trials_media ON trials (ig_media_id);
-- Tiempo de respuesta del equipo: primer evento "humano" de un contacto después de un "pase".
CREATE INDEX IF NOT EXISTS bot_evento_contacto_tipo ON bot_evento (cliente, contacto, tipo, at);
-- Citas de Calendly por fecha de creación.
CREATE INDEX IF NOT EXISTS bot_cita_creado ON bot_cita (cliente, origen, creado);
