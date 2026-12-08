# Conector de Claude para el panel

El panel se puede agregar a Claude (claude.ai, la app de escritorio o la del celular) como **conector personalizado**. Así cualquiera del equipo le pide reportes, cruces o datos a su Claude sin entrar al panel.

- **URL del conector:** `https://gravity-studios.com/mcp`
- **Código:** `worker/mcp.js` (servidor MCP y OAuth). Las lecturas salen de `lectura()` en `worker/agencia.js`.
- **Tablas:** `migrations/0007_conector_claude.sql`.

## Cómo se conecta alguien del equipo

1. En Claude: **Configuración → Conectores → Agregar conector personalizado**.
   - Nombre: `Panel Gravity`.
   - URL: `https://gravity-studios.com/mcp`.
   - No hace falta completar nada más (las opciones avanzadas, como Client ID, quedan vacías).
2. Tocar **Conectar**. Se abre la pantalla de login del panel.
   - **Si ya tiene usuario:** completar usuario y contraseña.
     - Juan puede dejar el usuario vacío y poner la `ADMIN_KEY`.
     - También se puede pegar la clave completa `usuario.contraseña` en el campo de contraseña.
   - **Si es la primera vez:** abrir "¿Primera vez? Tengo una invitación", pegar la invitación y elegir una contraseña de 14 caracteres o más.
     - La invitación se genera con `scripts\cargar-claves-panel.ps1 -Pasos invitacion`. Es de un solo uso y vence a las 72 h.
     - Con esto se crea el usuario y queda conectado.
3. Listo. Claude renueva el acceso solo: el token dura 8 h y el refresh, 60 días.

En el panel web (`/admin/`), la clave se escribe todo junto: `usuario.contraseña`.

## Qué puede leer

Todo es de solo lectura. Un usuario de cliente ve solo su cliente y no tiene `esquema` ni `sql`. Las herramientas son:

| Herramienta | Qué devuelve |
|---|---|
| `clientes` | Clientes y última llegada de cada ingesta |
| `resumen` | Números del período contra el anterior, serie diaria, "requiere atención" |
| `bot` | Embudo por fase, canales, origen, etiquetas, anuncios, citas, tiempo de respuesta |
| `instagram` | Métricas por día, publicaciones del período (máx. 120), trials, comentarios que agendan |
| `anuncios` | Meta Ads por creativo para una semana de lunes a domingo, con los números del bot |
| `embudo` | Embudos de una semana paso a paso (gente, % que pasó, promedio de 4 semanas, desvío), el cuello de botella, cortes frío/retargeting/orgánico, carteles del recurso y clics de Meta contra visitas. `cliente=all` da el cuello de cada cliente |
| `crm`, `persona`, `sugerencias` | El CRM completo, con nombres, identidades y línea de tiempo, más asistencia y cierres |
| `publicaciones`, `historias` | Todas las publicaciones o historias, con filtros por métrica, orden y páginas |
| `audiencia` | Seguidores contra no seguidores por día, y demografía |
| `ficha` | Una publicación, anuncio o creativo: retención, embudo hasta el cierre, anuncios y personas |
| `esquema` | Todas las tablas con su `CREATE TABLE` y una guía de cada una |
| `sql` | Cualquier `SELECT` sobre toda la base (máximo 2000 filas) |

**Qué no se puede hacer con `sql`:**
- Nada que escriba: la consulta va envuelta en `SELECT * FROM (...)` y además se rechazan las palabras de escritura y el `;`.
- Leer las tablas de claves y tokens: `panel_usuarios`, `panel_invitaciones`, `mcp_token`, `mcp_codigo` y `mcp_cliente`.

Las consultas pesadas cuentan para el límite de lecturas de D1 del plan gratis: 5 millones de filas por día.

## Registro y accesos

**Cada consulta queda en `mcp_log`**: usuario, herramienta, argumentos, duración y si anduvo. Para verlas:

```
npx.cmd wrangler d1 execute gravity-recurso --remote --command "SELECT at, usuario, herramienta, args FROM mcp_log ORDER BY id DESC LIMIT 50"
```

**Para sacarle el acceso a alguien:** borrar su usuario. Los tokens dejan de servir en el próximo pedido.

```
npx.cmd wrangler d1 execute gravity-recurso --remote --command "DELETE FROM panel_usuarios WHERE nombre='<nombre>'; DELETE FROM mcp_token WHERE usuario='<nombre>'"
```

**Para desconectar solo a Claude** y que la persona siga entrando al panel web, borrar únicamente sus filas de `mcp_token`.

## Detalles técnicos

- **MCP:** Streamable HTTP, solo respuestas JSON, sin sesión ni SSE (`GET /mcp` devuelve 405). Versiones del protocolo: 2025-11-25, 2025-06-18, 2025-03-26 y 2024-11-05.
- **OAuth 2.1:**
  - authorization code con PKCE S256;
  - registro dinámico de clientes, aceptado solo con los callbacks de Claude (`https://claude.ai/api/mcp/auth_callback`, `https://claude.com/...`) o con `localhost` (Claude Code y MCP Inspector);
  - metadatos en `/.well-known/oauth-protected-resource` y `/.well-known/oauth-authorization-server`.
- **Seguridad:**
  - códigos, tokens e invitaciones se guardan hasheados con SHA-256;
  - los códigos duran 5 minutos y sirven una sola vez;
  - el refresh token rota en cada uso;
  - un login fallido espera 0,8 s.
- **Limpieza:** el cron diario borra códigos y tokens vencidos, y el log de más de 180 días.
- **Prueba con MCP Inspector:** `npx @modelcontextprotocol/inspector`, con transporte "Streamable HTTP" y la URL de arriba.
