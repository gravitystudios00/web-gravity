-- Embudo semanal con cuello de botella (08/12/2026).

-- Frío, retargeting u orgánico de cada persona (por el nombre del conjunto o la campaña: "RT").
ALTER TABLE crm_persona ADD COLUMN anuncio_trafico TEXT;   -- frio | retargeting | organico
CREATE INDEX crm_persona_trafico ON crm_persona (cliente, anuncio_trafico);
-- Se recalcula la atribución de todos (atribuirPendientes, en la próxima ingesta) para llenar el tráfico.
UPDATE crm_persona SET anuncio_origen = NULL WHERE unida_a IS NULL;

-- De dónde vino el primer mensaje al bot, con el detalle (ej. landing → "hero", recurso → "fin_oferta").
ALTER TABLE bot_contacto ADD COLUMN origen_detalle TEXT;

-- Caché del embudo: las semanas cerradas quedan fijas; la actual se recalcula cada 30 minutos.
CREATE TABLE embudo_semana (
  cliente TEXT NOT NULL,
  semana TEXT NOT NULL,                 -- lunes (AAAA-MM-DD, hora de Argentina)
  datos TEXT NOT NULL,                  -- JSON con los pasos de cada embudo y cada corte
  calculado TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (cliente, semana)
);

-- Fases de Cleo (Gravity): dos caminos (guion y quiz) que se juntan en la invitación.
UPDATE clientes SET config = json_set(config,
  '$.fases', json('["Nuevo","Problema / objetivo","Intentos / cuello","Fuente","Instagram","Invitación","Agendar","Agendada"]'),
  '$.fase_listo', 5,
  '$.embudo_fases', json('[1,2,5,6,7]'))
WHERE slug = 'gravity';
UPDATE bot_contacto SET fase = CASE fase_txt
    WHEN 'nuevo' THEN 0
    WHEN 'problema' THEN 1 WHEN 'problema_otro' THEN 1 WHEN 'plan_objetivo' THEN 1
    WHEN 'intentos' THEN 2 WHEN 'plan_cuello' THEN 2
    WHEN 'fuente' THEN 3
    WHEN 'instagram' THEN 4
    WHEN 'invitacion' THEN 5 WHEN 'fin' THEN 5
    WHEN 'agendar' THEN 6
    WHEN 'agendada' THEN 7
    ELSE fase END
WHERE cliente = 'gravity';
