# Prompt de alta al panel (para el Claude de alguien del equipo)

Cómo sumar a alguien del equipo:
1. Juan genera una invitación: `powershell -ExecutionPolicy Bypass -File scripts\cargar-claves-panel.ps1 -Pasos invitacion`. Es de un solo uso y vence en 72 h.
2. Le manda a esa persona el prompt de abajo, con la invitación reemplazando `<INVITACION>`.
3. La persona lo pega en Claude Code (o en Claude de escritorio, con permiso para correr comandos). Su Claude crea la contraseña, la guarda en la compu, se conecta y queda listo para consultar.

**Si usa Claude en la web, el celular o la app sin terminal**, este prompt no sirve: que agregue el conector (ver [panel-conector-claude.md](panel-conector-claude.md)). Ahí mismo se usa la invitación.

**Para sacarle el acceso:**
```
npx.cmd wrangler d1 execute gravity-recurso --remote --command "DELETE FROM panel_usuarios WHERE nombre='<nombre>'"
```

---

```
Conectate al panel de métricas y CRM de Gravity Studios y dejalo configurado para que lo pueda consultar siempre.

Invitación (un solo uso): <INVITACION>

Pasos:
1. Generá una contraseña aleatoria fuerte (32 caracteres, letras y números) con el generador criptográfico del sistema, en el mismo comando que la usa. No la muestres en el chat ni la escribas en ningún archivo.
2. Date de alta: POST https://gravity-studios.com/api/agencia/alta con JSON {"invitacion": "<la invitación>", "clave": "<la contraseña>"}. La respuesta trae {"ok": true, "nombre": "..."}.
   Si responde 403, la invitación ya se usó o venció: avisame y pará.
3. Guardá la clave final del panel, "<nombre>.<contraseña>", en la variable de entorno de usuario PANEL_KEY:
   - Windows: [Environment]::SetEnvironmentVariable('PANEL_KEY', ..., 'User'), y también en $env:PANEL_KEY para esta sesión.
   - Mac/Linux: export PANEL_KEY=... en ~/.zshrc o ~/.bashrc.
   Hacé los pasos 1 a 3 en un solo comando, para que la contraseña nunca salga en pantalla.
4. Probá la conexión: GET https://gravity-studios.com/api/agencia/clientes con el header X-Admin-Key = PANEL_KEY. Tiene que responder 200.
5. Creá la skill ~/.claude/skills/panel-gravity/SKILL.md con el contenido de abajo, para que en cualquier conversación futura sepas consultar el panel.
6. Decime cómo copiar mi clave para entrar al panel web (https://gravity-studios.com/admin/). En Windows: [Environment]::GetEnvironmentVariable('PANEL_KEY','User') | Set-Clipboard. Después mostrame el resumen de la agencia de los últimos 7 días como prueba.

Contenido de la skill (SKILL.md):

---
name: panel-gravity
description: Consultar las métricas y el CRM de Gravity Studios (Gravity, Caro, Guille) desde la API del panel. Usar cuando pregunten por conversaciones, agendados, anuncios, creativos, Instagram, el bot, leads, el CRM o cualquier número de la agencia o de un cliente.
---

# Panel de métricas y CRM de Gravity Studios

API: https://gravity-studios.com/api/agencia/ con el header X-Admin-Key = variable de entorno PANEL_KEY. Nunca muestres ni copies su valor. Si responde 401, la clave falta o la revocaron.

Ejemplo (PowerShell):
Invoke-RestMethod "https://gravity-studios.com/api/agencia/resumen?cliente=all" -Headers @{ 'X-Admin-Key' = $env:PANEL_KEY } | ConvertTo-Json -Depth 8

Parámetros:
- cliente: all, gravity, caro o guille.
- desde/hasta: en UTC, "YYYY-MM-DD HH:MM:SS" (codificado en la URL). Argentina es UTC-3. Sin estos parámetros, se toman los últimos 7 días.

Consultas (GET):
- clientes: clientes y última carga de cada fuente.
- resumen?cliente=&desde=&hasta=: conversaciones, agendados, costo por agendado, seguidores, series por día, embudo y "Requiere atención".
- bot?cliente=&desde=&hasta=: embudo por fase, dónde se quedan, WhatsApp vs Instagram, etiquetas, citas, resultados por anuncio.
- instagram?cliente=&desde=&hasta=: seguidores, alcance, publicaciones con métricas, trials por creativo, TikTok y YouTube.
- anuncios?cliente=&semana=AAAA-MM-DD (lunes): una fila por creativo: gasto, resultados, CPR, Hook Rate, Retention Rate, CTR, conversaciones, calificados, agendados y costo por agendado.
- crm?cliente=&q=&estado=&canal=&temp=&offset=: personas del CRM (q busca por nombre, teléfono, usuario o email).
- persona?id=: ficha de una persona: canales, estado y línea de tiempo.
- sugerencias?cliente=: posibles duplicados entre Instagram y WhatsApp.

Significados:
- Estados: nuevo, conversando, calificado, listo (para agendar), agendado, cita_realizada, no_vino, cancelo, cliente, cerrado.
- Temperatura: caliente (lista para agendar o quiz caliente), tibio (conversó en los últimos 7 días), frio.
- El bot se actualiza cada 10 minutos. Instagram, Notion y Meta Ads, una vez por día a las 08:30 de Argentina.

Reglas:
- Solo lectura. Los POST (unir, separar, rechazar, estado, creativo, reconstruir) cambian el CRM: solo si te lo piden explícitamente para un caso puntual, y confirmá antes.
- El CRM tiene nombres y teléfonos de pacientes y leads: no los copies a otros servicios ni a archivos compartidos.
- Mostrá los números resumidos (tablas cortas, comparación contra el período anterior), nunca el JSON entero.
```
