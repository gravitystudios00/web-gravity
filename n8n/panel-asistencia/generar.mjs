// Arma workflow.json ("Panel → asistencia") con el código de validar.js y armar.js.
//   node n8n/panel-asistencia/generar.mjs
// Webhook: POST https://n8n.gravity-studios.com/webhook/panel-asistencia, header X-Panel-Secret
// (credencial "Panel Asistencia" de n8n = secret PANEL_ASISTENCIA_SECRET del Worker).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const leer = (f) => fs.readFileSync(path.join(dir, f), 'utf8');
const PG = { postgres: { id: 'pgBotGravity0001', name: 'Postgres Bot' } };
const cw = (id, name) => ({ httpHeaderAuth: { id, name } });
const http = (name, cred, pos) => ({
  parameters: {
    method: 'POST',
    url: '={{ $json.url }}',
    authentication: 'genericCredentialType',
    genericAuthType: 'httpHeaderAuth',
    sendBody: true,
    specifyBody: 'json',
    jsonBody: '={{ JSON.stringify($json.body) }}',
    options: { timeout: 30000 },
  },
  name,
  type: 'n8n-nodes-base.httpRequest',
  typeVersion: 4.2,
  position: pos,
  credentials: cred,
});

const wf = {
  id: 'botPanelAsist001',
  name: 'Bots · Panel → asistencia',
  active: false,
  settings: { executionOrder: 'v1', saveDataSuccessExecution: 'all', saveDataErrorExecution: 'all' },
  nodes: [
    {
      parameters: { httpMethod: 'POST', path: 'panel-asistencia', authentication: 'headerAuth', responseMode: 'responseNode', options: {} },
      name: 'Panel',
      type: 'n8n-nodes-base.webhook',
      typeVersion: 2,
      position: [0, 300],
      webhookId: '5f0c2a8e-3b7d-4c1e-9a6f-2d8b7e4c1a90',
      credentials: { httpHeaderAuth: { id: 'panelAsistencia1', name: 'Panel Asistencia' } },
    },
    { parameters: { jsCode: leer('validar.js') }, name: 'Validar', type: 'n8n-nodes-base.code', typeVersion: 2, position: [220, 300] },
    {
      parameters: { operation: 'executeQuery', query: '={{ $json.sql }}', options: {} },
      name: 'Leer contacto y cita',
      type: 'n8n-nodes-base.postgres',
      typeVersion: 2.5,
      position: [440, 300],
      alwaysOutputData: true,
      credentials: PG,
    },
    { parameters: { jsCode: leer('armar.js') }, name: 'Armar', type: 'n8n-nodes-base.code', typeVersion: 2, position: [660, 300] },
    {
      parameters: {
        mode: 'expression',
        numberOutputs: 4,
        output: "={{ $json.destino === 'sql' ? 0 : $json.destino === 'chatwoot' ? ($json.cliente === 'caro' ? 1 : 2) : 3 }}",
      },
      name: '¿Adónde?',
      type: 'n8n-nodes-base.switch',
      typeVersion: 3.2,
      position: [880, 300],
    },
    {
      parameters: { operation: 'executeQuery', query: '={{ $json.sql }}', options: {} },
      name: 'Postgres tareas',
      type: 'n8n-nodes-base.postgres',
      typeVersion: 2.5,
      position: [1100, 100],
      credentials: PG,
    },
    http('Chatwoot Caro', cw('cwBotCaro0000001', 'Chatwoot Bot Caro'), [1100, 260]),
    http('Chatwoot Guille', cw('cwBotGuille00001', 'Chatwoot Bot Guille'), [1100, 420]),
    {
      parameters: {
        respondWith: 'json',
        responseBody: "={{ JSON.stringify({ ok: $json.ok, accion: $json.accion, texto: $json.texto, error: $json.error }) }}",
        options: { responseCode: '={{ $json.ok ? 200 : 400 }}' },
      },
      name: 'Responder',
      type: 'n8n-nodes-base.respondToWebhook',
      typeVersion: 1.1,
      position: [1100, 580],
    },
  ],
  connections: {
    Panel: { main: [[{ node: 'Validar', type: 'main', index: 0 }]] },
    Validar: { main: [[{ node: 'Leer contacto y cita', type: 'main', index: 0 }]] },
    'Leer contacto y cita': { main: [[{ node: 'Armar', type: 'main', index: 0 }]] },
    Armar: { main: [[{ node: '¿Adónde?', type: 'main', index: 0 }]] },
    '¿Adónde?': {
      main: [
        [{ node: 'Postgres tareas', type: 'main', index: 0 }],
        [{ node: 'Chatwoot Caro', type: 'main', index: 0 }],
        [{ node: 'Chatwoot Guille', type: 'main', index: 0 }],
        [{ node: 'Responder', type: 'main', index: 0 }],
      ],
    },
  },
  pinData: {},
};

fs.writeFileSync(path.join(dir, 'workflow.json'), JSON.stringify(wf, null, 2) + '\n');
console.log('workflow.json listo');
