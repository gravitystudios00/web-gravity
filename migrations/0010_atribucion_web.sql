-- Atribución de anuncios: qué anuncio trajo a cada persona del CRM.
--   bot  el anuncio de Click to WhatsApp (bot_contacto.anuncio_id), exacto.
--   web  el primer contacto pago de la web (sesiones con utm_medium = 'paid' o ad_id),
--        pasado al anuncio por ad_id o por nombre (utm_content = {{ad.name}}, cortado a 100).
-- Se precalcula en recalcularPersonas (worker/crm.js) para no hacer subconsultas por fila.

-- ad_id={{ad.id}} en los parámetros de URL de los anuncios: atribución exacta.
ALTER TABLE sesiones ADD COLUMN ad_id TEXT;
ALTER TABLE visitantes ADD COLUMN first_ad_id TEXT;
ALTER TABLE visitantes ADD COLUMN last_ad_id TEXT;

ALTER TABLE crm_persona ADD COLUMN anuncio_id TEXT;         -- ad_id de Meta (NULL si no se pudo pasar al anuncio)
ALTER TABLE crm_persona ADD COLUMN anuncio_nombre TEXT;     -- nombre del anuncio, o utm_content si no hubo match, o "Meta (sin parámetros)"
ALTER TABLE crm_persona ADD COLUMN anuncio_campana TEXT;
ALTER TABLE crm_persona ADD COLUMN anuncio_conjunto TEXT;
ALTER TABLE crm_persona ADD COLUMN anuncio_origen TEXT;     -- bot | web | '' (calculada, sin anuncio) | NULL (falta calcular)
ALTER TABLE crm_persona ADD COLUMN anuncio_pagina TEXT;     -- web: página de entrada (/plan, /)
ALTER TABLE crm_persona ADD COLUMN anuncio_fecha TEXT;      -- fecha del clic (web) o del primer mensaje (bot)

CREATE INDEX IF NOT EXISTS crm_persona_anuncio ON crm_persona (cliente, anuncio_id);
-- atribuirPendientes (worker/crm.js) busca las que faltan calcular cada 30 minutos.
CREATE INDEX IF NOT EXISTS crm_persona_atribucion ON crm_persona (anuncio_origen, anuncio_id);
