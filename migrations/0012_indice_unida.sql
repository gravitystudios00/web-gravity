-- Las subconsultas de cierres del CRM buscan las personas unidas a otra (unida_a = p.id).
-- Sin índice, cada una recorría toda crm_persona: el listado del CRM leía cientos de miles de filas.
CREATE INDEX IF NOT EXISTS crm_persona_unida ON crm_persona (unida_a);
