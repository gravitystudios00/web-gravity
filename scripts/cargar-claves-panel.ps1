# Carga las claves del super panel (/admin/) en los tres lugares que las usan.
# Lo corre Juan en su PowerShell, desde la carpeta del repo:
#
#   powershell -ExecutionPolicy Bypass -File scripts\cargar-claves-panel.ps1
#
# Ninguna clave se muestra en pantalla ni queda guardada en un archivo:
#   1. ADMIN_KEY          la elegís vos (la contraseña para entrar al panel)  -> Worker
#   2. INGESTA_KEY        se genera sola, al azar                             -> Worker + GitHub + n8n
#   3. OPENAI_API_KEY     se toma del .env del repo de publicación            -> Worker
#                         (la usan el recurso y la IA que une perfiles de Instagram y WhatsApp)
#
# Para repetir solo algunos pasos:  -Pasos ingesta,ia,meta   (admin, ingesta, ia, meta)
# Para sumar a alguien del equipo con su propia contraseña:  -Pasos invitacion  (se da de alta solo, con el prompt de docs\panel-alta-claude.md)
#   o, cargando vos la contraseña:                            -Pasos usuario     (ADMIN_KEY_<NOMBRE>)
# Para un cliente (ve solo sus datos, sin la vista Agencia ni la herramienta sql):
#                                                             -Pasos invitacion -Cliente caro
#   4. META_ADS_TOKEN     opcional: si ya lo tenés, lo pegás                   -> GitHub

param([string[]]$Pasos = @('admin', 'ingesta', 'ia', 'meta'), [string]$Cliente = '')
# Con powershell -File la lista llega como un solo texto ("ingesta,ia,meta"): se separa acá.
$Pasos = @($Pasos | ForEach-Object { $_ -split ',' } | ForEach-Object { $_.Trim() } | Where-Object { $_ })
$ErrorActionPreference = 'Stop'
$repoWeb = Split-Path -Parent $PSScriptRoot
$repoPub = 'C:\Claude\Publicacion Automatica IG'
$ghRepo = 'gravitystudios00/publicacion-automatica-ig'
$ssh = @('-i', "$HOME\.ssh\gravity_vps", '-o', 'ConnectTimeout=20', 'deploy@167.233.235.169')
Set-Location $repoWeb

function Leer-Secreto([string]$pregunta) {
  $s = Read-Host -Prompt $pregunta -AsSecureString
  [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s))
}
function Poner-En-Worker([string]$nombre, [string]$valor) {
  $valor | npx.cmd wrangler secret put $nombre | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "No se pudo guardar $nombre en el Worker." }
  Write-Host "  OK  $nombre en el Worker" -ForegroundColor Green
}
function Poner-En-GitHub([string]$nombre, [string]$valor) {
  gh secret set $nombre --repo $ghRepo --body $valor | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "No se pudo guardar $nombre en GitHub." }
  Write-Host "  OK  $nombre en GitHub ($ghRepo)" -ForegroundColor Green
}

Write-Host ''
if ($Pasos -contains 'admin') {
Write-Host '== 1. Clave para entrar al panel (ADMIN_KEY) ==' -ForegroundColor Yellow
Write-Host 'Elegí una contraseña larga. Es la misma del panel web y del admin del recurso.'
do {
  $admin = Leer-Secreto 'Contraseña del panel'
  $otra = Leer-Secreto 'Repetila'
  if ($admin -ne $otra) { Write-Host 'No coinciden, probá de nuevo.' -ForegroundColor Red }
  elseif ($admin.Length -lt 12) { Write-Host 'Muy corta: usá 12 caracteres o más.' -ForegroundColor Red; $otra = $null }
} while ($admin -ne $otra)
Poner-En-Worker 'ADMIN_KEY' $admin
}

Write-Host ''
if ($Pasos -contains 'usuario') {
Write-Host '== Usuario extra del panel (ADMIN_KEY_<NOMBRE>) ==' -ForegroundColor Yellow
Write-Host 'Otra persona del equipo con su propia contraseña (mismo acceso que la tuya).'
do { $nombre = (Read-Host 'Nombre (solo letras, ej. tomas)').Trim().ToUpper() } while ($nombre -notmatch '^[A-Z0-9]{2,20}$')
Write-Host 'Que la escriba esa persona, o Enter para generar una al azar.'
$clave = Leer-Secreto "Contraseña de $nombre (12 caracteres o más)"
if (-not $clave) {
  $bytes = New-Object byte[] 18
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  $clave = [Convert]::ToBase64String($bytes).Replace('+', 'x').Replace('/', 'y')
  Write-Host "  Contraseña generada (pasásela en privado, no se vuelve a mostrar): $clave" -ForegroundColor Cyan
} elseif ($clave.Length -lt 12) { throw 'Muy corta: usá 12 caracteres o más.' }
Poner-En-Worker "ADMIN_KEY_$nombre" $clave
Write-Host "  Para sacarle el acceso:  npx.cmd wrangler secret delete ADMIN_KEY_$nombre" -ForegroundColor DarkGray
}

Write-Host ''
if ($Pasos -contains 'invitacion') {
Write-Host '== Invitación al panel (un solo uso, vence en 72 h) ==' -ForegroundColor Yellow
do { $nombre = (Read-Host 'Nombre de la persona (solo letras, ej. tomas)').Trim().ToLower() } while ($nombre -notmatch '^[a-z0-9]{2,20}$')
$bytes = New-Object byte[] 24
[Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
$codigo = ([Convert]::ToBase64String($bytes)).Replace('+', '-').Replace('/', '_').TrimEnd('=')
$hash = -join ([Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($codigo)) | ForEach-Object { $_.ToString('x2') })
$Cliente = $Cliente.Trim().ToLower()
if ($Cliente -and $Cliente -notmatch '^[a-z0-9_-]{2,30}$') { throw 'Cliente inválido: usá el slug (ej. caro).' }
$valorCliente = if ($Cliente) { "'$Cliente'" } else { 'NULL' }
if ($Cliente) { Write-Host "  Usuario del cliente ${Cliente}: va a ver solo sus datos." -ForegroundColor DarkGray }
npx.cmd wrangler d1 execute gravity-recurso --remote --command "INSERT INTO panel_invitaciones (hash, nombre, vence, cliente) VALUES ('$hash', '$nombre', datetime('now', '+72 hours'), $valorCliente)" | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'No se pudo guardar la invitación.' }
Write-Host "  Invitación para ${nombre}: $codigo" -ForegroundColor Cyan
Write-Host '  Mandásela junto con el prompt de alta (docs\panel-alta-claude.md). Sirve una sola vez.' -ForegroundColor DarkGray
}

Write-Host ''
if ($Pasos -contains 'ingesta') {
Write-Host '== 2. Clave de ingesta (INGESTA_KEY) ==' -ForegroundColor Yellow
Write-Host 'Se genera sola. La usan el servidor (n8n) y GitHub para mandarle datos al panel.'
$bytes = New-Object byte[] 32
[Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
$ingesta = -join ($bytes | ForEach-Object { $_.ToString('x2') })
Poner-En-Worker 'INGESTA_KEY' $ingesta
Poner-En-GitHub 'INGESTA_KEY' $ingesta
# Credencial "Panel Ingesta" de n8n (Header Auth: X-Ingesta-Key). Viaja por la entrada estándar de SSH.
# -InputObject: con el pipe PowerShell manda el objeto suelto y n8n espera una lista.
$cred = ConvertTo-Json -Depth 5 -Compress -InputObject @(@{ id = 'panelIngesta0001'; name = 'Panel Ingesta'; type = 'httpHeaderAuth'; data = @{ name = 'X-Ingesta-Key'; value = $ingesta } })
$remoto = "cd /opt/gravity-bot && docker compose exec -T n8n sh -c 'cat > /tmp/panel-cred.json && n8n import:credentials --input=/tmp/panel-cred.json; s=`$?; rm -f /tmp/panel-cred.json; exit `$s'"
$salida = $cred | ssh @ssh $remoto 2>&1
if ($LASTEXITCODE -ne 0 -or -not ($salida -match 'Successfully imported')) { $salida | Select-Object -Last 5 | Write-Host; throw 'No se pudo crear la credencial en n8n.' }
Write-Host '  OK  credencial "Panel Ingesta" en n8n' -ForegroundColor Green
}

Write-Host ''
if ($Pasos -contains 'ia') {
Write-Host '== 3. OpenAI para el recurso y para unir perfiles de Instagram y WhatsApp (OPENAI_API_KEY) ==' -ForegroundColor Yellow
$anth = $null
$envPub = Join-Path $repoPub '.env'
if (Test-Path $envPub) {
  $linea = Get-Content $envPub | Where-Object { $_ -match '^\s*OPENAI_API_KEY\s*=' } | Select-Object -First 1
  if ($linea) { $anth = ($linea -replace '^\s*OPENAI_API_KEY\s*=\s*', '').Trim().Trim('"').Trim("'") }
}
if ($anth) {
  Write-Host 'Se usa la misma clave que ya tiene el repo de publicación.'
} else {
  $anth = Leer-Secreto 'Pegá la API key de OpenAI (Enter para saltear)'
}
if ($anth) { Poner-En-Worker 'OPENAI_API_KEY' $anth } else { Write-Host '  Salteado: los duplicados quedan como sugerencia para confirmar a mano.' -ForegroundColor DarkYellow }
}

Write-Host ''
if ($Pasos -contains 'meta') {
Write-Host '== 4. Token de Meta Ads (META_ADS_TOKEN) ==' -ForegroundColor Yellow
$meta = Leer-Secreto 'Pegá el token con ads_read (Enter para saltear y hacerlo después)'
if ($meta) { Poner-En-GitHub 'META_ADS_TOKEN' $meta } else { Write-Host '  Salteado: la parte de anuncios se saltea hasta que lo cargues.' -ForegroundColor DarkYellow }
}

Write-Host ''
Write-Host 'Listo. Avisale a Claude para que instale el workflow "Bots · Panel sync" en el servidor.' -ForegroundColor Cyan
