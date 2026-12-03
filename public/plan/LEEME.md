# Imágenes del quiz (/plan)

Las tres tarjetas del principio del quiz son capturas reales del panel del
recurso (`/recurso`), no maquetas.

- `recurso-oferta.webp`: paso "Tu oferta" (la tarjeta del centro).
- `recurso-avatar.webp`: paso "Tu paciente ideal".
- `recurso-guion.webp`: un guion talking head abierto.

## Cómo se sacaron

- Los datos son de un ejemplo **inventado**: "Laura, médica estética en Córdoba",
  con rinomodelación, toxina y bioestimuladores. No aparece ningún cliente
  ni paciente real.
- Se abrió `/recurso` en local con Playwright, respondiendo
  `/api/recurso/estado` con ese estado falso (oferta, avatar y dos guiones).
- Cada paso se recortó a 560 px de ancho y se pasó a WebP con sharp.

Para rehacerlas (por ejemplo, si cambia el diseño del recurso), se repite lo
mismo: se carga un estado de ejemplo, se captura cada paso y se recorta a
560 px de ancho. Nunca uses datos de una persona real.
