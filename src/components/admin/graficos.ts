/**
 * Gráficos del super panel, en SVG a mano (sin librerías).
 *
 * Reglas (skill dataviz): marcas finas, extremos redondeados de 4px apoyados en
 * la base, líneas de 2px, grilla tenue, un solo eje, el texto en colores de
 * texto (nunca el color de la serie) y tooltip al pasar el mouse.
 * Una serie destacada va en el amarillo de Gravity; la serie de contexto en
 * gris (no compiten dos colores de marca).
 */

export const COLOR = {
  marca: '#eabe3f',
  contexto: '#74716a',
  grilla: 'rgba(255,255,255,0.07)',
  bien: '#58c98c',
  mal: '#e8705f',
};

export const esc = (v: unknown) =>
  String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
export const num = (n: unknown, dec = 0) =>
  n == null || Number.isNaN(Number(n)) ? '—' : Number(n).toLocaleString('es-AR', { maximumFractionDigits: dec, minimumFractionDigits: 0 });

/** Barra redondeada solo arriba (apoyada en la base). */
function barra(x: number, y: number, w: number, h: number, r = 4) {
  if (h <= 0) return '';
  const rr = Math.min(r, w / 2, h);
  return `M${x},${y + h}V${y + rr}Q${x},${y} ${x + rr},${y}H${x + w - rr}Q${x + w},${y} ${x + w},${y + rr}V${y + h}Z`;
}

/** Sparkline de una tarjeta: área suave + línea de 2px + punto final. */
export function sparkline(valores: number[], color = COLOR.marca) {
  const v = valores.map((x) => Number(x) || 0);
  if (v.length < 2) return '';
  const W = 120;
  const H = 36;
  const max = Math.max(...v, 1);
  const min = Math.min(...v, 0);
  const pts = v.map((y, i) => [(i / (v.length - 1)) * W, H - 3 - ((y - min) / (max - min || 1)) * (H - 6)]);
  const linea = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join('');
  const [lx, ly] = pts[pts.length - 1];
  return `<svg class="spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">
    <path d="${linea}L${W},${H}L0,${H}Z" fill="${color}" opacity=".12"/>
    <path d="${linea}" fill="none" stroke="${color}" stroke-width="2" vector-effect="non-scaling-stroke" stroke-linejoin="round" stroke-linecap="round"/>
    <circle cx="${lx}" cy="${ly}" r="2.5" fill="${color}"/>
  </svg>`;
}

/**
 * Barras por día (serie de contexto) con una línea destacada encima, en el mismo eje.
 * dias: [{ etiqueta, barra, linea }]
 */
export function barrasYLinea(
  dias: { etiqueta: string; barra: number; linea: number }[],
  nombres: { barra: string; linea: string }
) {
  if (!dias.length) return '<p class="vacio">Sin datos en el período.</p>';
  const W = 640;
  const H = 220;
  const pad = { t: 12, r: 8, b: 26, l: 30 };
  const iw = W - pad.l - pad.r;
  const ih = H - pad.t - pad.b;
  const max = Math.max(1, ...dias.map((d) => Math.max(d.barra || 0, d.linea || 0)));
  const paso = Math.max(1, Math.ceil(max / 4));
  const tope = paso * 4;
  const y = (v: number) => pad.t + ih - (v / tope) * ih;
  const bw = Math.max(3, Math.min(18, (iw / dias.length) * 0.5));
  const cx = (i: number) => pad.l + (iw / dias.length) * (i + 0.5);
  const grilla = [0, 1, 2, 3, 4]
    .map((k) => `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y(k * paso)}" y2="${y(k * paso)}" stroke="${COLOR.grilla}"/>
      <text x="${pad.l - 6}" y="${y(k * paso) + 4}" text-anchor="end" class="eje">${k * paso}</text>`)
    .join('');
  const cada = Math.ceil(dias.length / 8);
  const etiquetas = dias
    .map((d, i) => (mostrarEtiqueta(i, dias.length, cada) ? `<text x="${cx(i)}" y="${H - 8}" text-anchor="middle" class="eje">${esc(d.etiqueta)}</text>` : ''))
    .join('');
  const barras = dias.map((d, i) => `<path d="${barra(cx(i) - bw / 2, y(d.barra || 0), bw, ih + pad.t - y(d.barra || 0))}" fill="${COLOR.contexto}" opacity=".55"/>`).join('');
  const linea = dias.map((d, i) => `${i ? 'L' : 'M'}${cx(i).toFixed(1)},${y(d.linea || 0).toFixed(1)}`).join('');
  const puntos = dias.map((d, i) => (d.linea ? `<circle cx="${cx(i)}" cy="${y(d.linea)}" r="4" fill="${COLOR.marca}" stroke="var(--g-surface)" stroke-width="2"/>` : '')).join('');
  // Zonas de hover más anchas que la marca.
  const zonas = dias
    .map(
      (d, i) =>
        `<rect x="${cx(i) - iw / dias.length / 2}" y="${pad.t}" width="${iw / dias.length}" height="${ih}" fill="transparent"
          data-tip="${esc(`<b>${esc(d.etiqueta)}</b><br>${esc(nombres.barra)}: ${num(d.barra)}<br>${esc(nombres.linea)}: ${num(d.linea)}`)}"/>`
    )
    .join('');
  return `<div class="leyenda"><span><i style="background:${COLOR.contexto}"></i>${esc(nombres.barra)}</span><span><i style="background:${COLOR.marca}"></i>${esc(nombres.linea)}</span></div>
  <svg class="grafico" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(nombres.barra)} y ${esc(nombres.linea)} por día">
    ${grilla}${barras}
    <path d="${linea}" fill="none" stroke="${COLOR.marca}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
    ${puntos}${etiquetas}${zonas}
  </svg>`;
}

/** Línea simple (una serie), por ejemplo seguidores. */
export function linea(puntos: { etiqueta: string; valor: number | null }[], nombre: string) {
  const p = puntos.filter((x) => x.valor != null) as { etiqueta: string; valor: number }[];
  if (p.length < 2) return '<p class="vacio">Todavía no hay suficientes días medidos.</p>';
  const W = 640;
  const H = 180;
  const pad = { t: 12, r: 8, b: 26, l: 48 };
  const iw = W - pad.l - pad.r;
  const ih = H - pad.t - pad.b;
  let min = Math.min(...p.map((x) => x.valor));
  let max = Math.max(...p.map((x) => x.valor));
  if (min === max) {
    min -= 1;
    max += 1;
  }
  const m = (max - min) * 0.15;
  min -= m;
  max += m;
  const x = (i: number) => pad.l + (i / (p.length - 1)) * iw;
  const y = (v: number) => pad.t + ih - ((v - min) / (max - min)) * ih;
  const d = p.map((q, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(q.valor).toFixed(1)}`).join('');
  const grilla = [0, 1, 2, 3]
    .map((k) => {
      const v = min + ((max - min) * k) / 3;
      return `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y(v)}" y2="${y(v)}" stroke="${COLOR.grilla}"/><text x="${pad.l - 6}" y="${y(v) + 4}" text-anchor="end" class="eje">${num(v)}</text>`;
    })
    .join('');
  const cada = Math.ceil(p.length / 7);
  const et = p.map((q, i) => (mostrarEtiqueta(i, p.length, cada) ? `<text x="${x(i)}" y="${H - 8}" text-anchor="middle" class="eje">${esc(q.etiqueta)}</text>` : '')).join('');
  const zonas = p
    .map((q, i) => `<rect x="${x(i) - iw / p.length / 2}" y="${pad.t}" width="${iw / p.length}" height="${ih}" fill="transparent" data-tip="${esc(`<b>${esc(q.etiqueta)}</b><br>${esc(nombre)}: ${num(q.valor)}`)}"/>`)
    .join('');
  return `<svg class="grafico" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(nombre)}">
    ${grilla}<path d="${d}L${x(p.length - 1)},${pad.t + ih}L${pad.l},${pad.t + ih}Z" fill="${COLOR.marca}" opacity=".08"/>
    <path d="${d}" fill="none" stroke="${COLOR.marca}" stroke-width="2" stroke-linejoin="round"/>${et}${zonas}
  </svg>`;
}

/**
 * Embudo horizontal: cada paso con su barra (del ancho relativo al primero),
 * el número, el % sobre el paso anterior y cuántos se quedaron ahí.
 */
export function embudo(pasos: { nombre: string; n: number; quedan?: number }[]) {
  if (!pasos.length || !pasos[0].n) return '<p class="vacio">Sin conversaciones en el período.</p>';
  const base = pasos[0].n;
  return `<ol class="embudo">${pasos
    .map((p, i) => {
      const ancho = Math.max(1.5, (p.n / base) * 100);
      const prev = i ? pasos[i - 1].n : 0;
      const conv = i && prev ? Math.round((p.n / prev) * 100) : null;
      return `<li data-tip="${esc(`<b>${esc(p.nombre)}</b><br>${num(p.n)} personas (${Math.round((p.n / base) * 100)} % del total)${p.quedan != null ? `<br>Se quedaron acá: ${num(p.quedan)}` : ''}`)}">
        <span class="embudo__nombre">${esc(p.nombre)}</span>
        <span class="embudo__pista"><span class="embudo__barra" style="width:${ancho}%"></span></span>
        <span class="embudo__n">${num(p.n)}</span>
        <span class="embudo__conv">${conv == null ? '' : `${conv} %`}</span>
      </li>`;
    })
    .join('')}</ol>`;
}

/** Barras horizontales por categoría (una sola serie, ordenadas). */
export function barrasH(filas: { nombre: string; n: number; extra?: string }[], max?: number) {
  if (!filas.length) return '<p class="vacio">Sin datos.</p>';
  const tope = max || Math.max(1, ...filas.map((f) => f.n));
  return `<ul class="barrash">${filas
    .map(
      (f) => `<li data-tip="${esc(`<b>${esc(f.nombre)}</b><br>${num(f.n)}${f.extra ? ` · ${esc(f.extra)}` : ''}`)}">
      <span class="barrash__nombre">${esc(f.nombre)}</span>
      <span class="barrash__pista"><span style="width:${Math.max(1.5, (f.n / tope) * 100)}%"></span></span>
      <span class="barrash__n">${num(f.n)}${f.extra ? `<small>${esc(f.extra)}</small>` : ''}</span>
    </li>`
    )
    .join('')}</ul>`;
}

/** Anillo de porcentaje (una proporción, con el número grande en el centro). */
export function anillo(parte: number, total: number, texto: string) {
  const p = total ? Math.min(1, parte / total) : 0;
  const r = 42;
  const c = 2 * Math.PI * r;
  return `<div class="anillo"><svg viewBox="0 0 100 100" aria-hidden="true">
      <circle cx="50" cy="50" r="${r}" fill="none" stroke="rgba(255,255,255,.08)" stroke-width="9"/>
      <circle cx="50" cy="50" r="${r}" fill="none" stroke="${COLOR.marca}" stroke-width="9" stroke-linecap="round"
        stroke-dasharray="${(c * p).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 50 50)"/>
    </svg><div><b>${total ? Math.round(p * 100) : 0}%</b><span>${esc(texto)}</span></div></div>`;
}

/** Tooltip único para todo lo que tenga data-tip (se posiciona junto al puntero). */
export function activarTooltips(root: HTMLElement) {
  const tip = document.createElement('div');
  tip.className = 'tip';
  tip.hidden = true;
  document.body.append(tip);
  root.addEventListener('pointermove', (e) => {
    const el = (e.target as Element).closest?.('[data-tip]') as HTMLElement | null;
    if (!el) {
      tip.hidden = true;
      return;
    }
    tip.innerHTML = el.dataset.tip || '';
    tip.hidden = false;
    const r = tip.getBoundingClientRect();
    const x = Math.min(window.innerWidth - r.width - 8, e.clientX + 14);
    const y = e.clientY - r.height - 12 < 8 ? e.clientY + 16 : e.clientY - r.height - 12;
    tip.style.transform = `translate(${x}px, ${y}px)`;
  });
  root.addEventListener('pointerleave', () => (tip.hidden = true));
}

/** Etiquetas del eje x: una cada `cada`, más la última si no queda pegada a la anterior. */
function mostrarEtiqueta(i: number, n: number, cada: number) {
  if (i === n - 1) return (n - 1) % cada === 0 || (n - 1) % cada >= cada / 2 + 0.5;
  return i % cada === 0;
}
