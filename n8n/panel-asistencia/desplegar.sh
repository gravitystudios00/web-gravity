#!/bin/sh
# Despliega "Bots · Panel → asistencia" en el n8n del servidor. Se corre en el servidor:
#   sh desplegar.sh /tmp/panel-asistencia      (carpeta con workflow.json)
# La credencial "Panel Asistencia" (X-Panel-Secret) se importa aparte, por la entrada estándar,
# para que el secreto no quede en ningún archivo. Igual que los despliegues de bot/instagram/desplegar:
# importa, publica y reinicia n8n con Chatwoot dejando las charlas pendientes si el bot no responde.
# Para volver atrás: update workflow_entity set active = false where id = 'botPanelAsist001'; y reiniciar n8n.
set -e
DIR=$1
[ -f "$DIR/workflow.json" ] || { echo "Falta $DIR/workflow.json"; exit 1; }
cd /opt/gravity-bot
PGN="docker exec -i gravity-bot-postgres-1 psql -U postgres -d n8n -At -v ON_ERROR_STOP=1"
PGC="docker exec -i gravity-bot-postgres-1 psql -U postgres -d chatwoot_production -At -v ON_ERROR_STOP=1"

echo "== 1. Ejecuciones en curso"
EN_CURSO=$(echo "select count(*) from execution_entity where status in ('running','new') and \"deletedAt\" is null;" | $PGN)
[ "$EN_CURSO" = "0" ] || { echo "Hay $EN_CURSO ejecuciones en curso. Probá de nuevo en un minuto."; exit 1; }
CRED=$(echo "select count(*) from credentials_entity where id = 'panelAsistencia1';" | $PGN)
[ "$CRED" = "1" ] || { echo "Falta la credencial Panel Asistencia."; exit 1; }
echo "ok"

echo "== 2. Etiqueta cita_asistio en Chatwoot (Caro y Guille)"
echo "insert into labels (title, description, color, show_on_sidebar, account_id, created_at, updated_at)
select 'cita_asistio', 'Vino a la cita (marcado en el panel)', '#00b894', true, a, now(), now()
from unnest(array[3, 4]) a where not exists (select 1 from labels l where l.account_id = a and l.title = 'cita_asistio');" | $PGC

echo "== 3. Chatwoot: charlas pendientes si el bot falla (mientras se reinicia n8n)"
echo "update accounts set settings = settings || '{\"keep_pending_on_bot_failure\": true}' where id in (2,3,4);" | $PGC >/dev/null
restaurar() { echo "update accounts set settings = settings - 'keep_pending_on_bot_failure' where id in (2,3,4);" | $PGC >/dev/null; }
trap restaurar EXIT
T0=$(date -u +%Y-%m-%dT%H:%M:%SZ)

echo "== 4. Importar y publicar"
docker exec gravity-bot-n8n-1 rm -rf /tmp/panel-asistencia
docker exec gravity-bot-n8n-1 mkdir -p /tmp/panel-asistencia
docker cp "$DIR/workflow.json" gravity-bot-n8n-1:/tmp/panel-asistencia/workflow.json
docker exec gravity-bot-n8n-1 n8n import:workflow --input=/tmp/panel-asistencia/workflow.json 2>&1 | grep -i "import" || true
docker exec gravity-bot-n8n-1 rm -rf /tmp/panel-asistencia
N=$(echo "update workflow_entity w set active = true, \"activeVersionId\" = w.\"versionId\"
where w.id = 'botPanelAsist001' and exists (select 1 from workflow_history h where h.\"workflowId\" = w.id and h.\"versionId\" = w.\"versionId\") returning w.id;" | $PGN | grep -vc "^UPDATE" || true)
echo "publicado: $N"

echo "== 5. Reiniciar n8n"
docker restart gravity-bot-n8n-1 >/dev/null
for i in $(seq 1 120); do
  docker logs --since "$T0" gravity-bot-n8n-1 2>&1 | grep -q "Editor is now accessible" && break
  sleep 1
done
sleep 3
T1=$(date -u +%Y-%m-%dT%H:%M:%SZ)
restaurar; trap - EXIT
echo "ajuste de Chatwoot restaurado"

echo "== 6. Verificación"
echo "select name, case when active and \"activeVersionId\" = \"versionId\" then 'activo' else 'NO ACTIVO' end from workflow_entity where active or id = 'botPanelAsist001' order by name;" | $PGN
echo "sin clave: $(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' -d '{}' https://n8n.gravity-studios.com/webhook/panel-asistencia) (403 esperado)"
for p in chatwoot-bot chatwoot-guille chatwoot-caro; do
  echo "webhook $p: $(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' -d '{"event":"prueba_despliegue"}' "https://n8n.gravity-studios.com/webhook/$p")"
done
docker logs --since "$T0" gravity-bot-n8n-1 2>&1 | grep -i "error\|fail" | grep -v "Python" | head -5 || true

echo "== 7. Mensajes que entraron mientras se reiniciaba ($T0 a $T1)"
echo "select m.id, i.name, m.created_at::timestamp(0), left(coalesce(m.content, '[adjunto]'), 60)
from messages m join inboxes i on i.id = m.inbox_id join agent_bot_inboxes ab on ab.inbox_id = m.inbox_id
where m.created_at between '$T0'::timestamptz - interval '5 seconds' and '$T1'::timestamptz + interval '5 seconds'
  and m.message_type = 0 and m.private = false
order by m.id;" | $PGC
echo "listo"
