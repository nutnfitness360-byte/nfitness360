/* ============================================================
   Recorrido guiado (globos de ayuda por sección) — motor propio, SIN librerías.
   Solo se enciende en la instancia DEMO de Aretia (dominio aretia/sistemanutricio
   y sin marca propia REACT_APP_BRAND_COLORS). Cada sección tiene su propio tour,
   que arranca la primera vez que entras (una vez por sesión) y se puede repetir
   con el botón "?". Usa las variables de tema (var(--gold), var(--dark)...), así
   que toma los colores de la instancia automáticamente.
   ============================================================ */

export function esPruebaAretia() {
  try {
    const marca = (process.env.REACT_APP_MARCA || '').toLowerCase();
    let esAretia;
    if (marca) esAretia = marca !== 'natalia';
    else {
      const h = (typeof window !== 'undefined' && window.location && window.location.hostname) || '';
      esAretia = h.indexOf('sistemanutricio') !== -1 || h.indexOf('aretia') !== -1;
    }
    return esAretia && !process.env.REACT_APP_BRAND_COLORS;
  } catch (_) { return false; }
}

let _activo = null;

function el(tag, estilo, texto) {
  const n = document.createElement(tag);
  if (estilo) n.setAttribute('style', estilo);
  if (texto != null) n.textContent = texto;
  return n;
}

// Corre una lista de pasos: [{ el?: selector, titulo, desc, lado? ('der'|'izq'|'arriba'|'abajo') }]
export function correrRecorrido(pasos, opts) {
  opts = opts || {};
  if (!pasos || !pasos.length) return null;
  if (_activo) { _activo.cerrar(); }

  const PAD = 8, R = 12, GAP = 12;
  const DIM = 'rgba(20,38,64,0.66)';

  const capa = el('div', 'position:fixed;inset:0;z-index:3200;');
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('style', 'position:absolute;inset:0;width:100%;height:100%;');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('fill', DIM);
  path.setAttribute('fill-rule', 'evenodd');
  svg.appendChild(path);
  capa.appendChild(svg);

  const pop = el('div',
    'position:absolute;max-width:330px;width:min(330px,calc(100vw - 32px));background:var(--card,#fff);' +
    'border-radius:14px;box-shadow:0 20px 54px rgba(20,38,64,0.34);padding:17px 18px 15px;' +
    'font-family:var(--font,sans-serif);opacity:0;transition:opacity .18s ease,top .18s ease,left .18s ease;');
  capa.appendChild(pop);
  document.body.appendChild(capa);

  let i = 0;
  const estado = { cerrar };

  function cerrar() {
    window.removeEventListener('resize', reposicion);
    window.removeEventListener('keydown', onKey);
    if (capa.parentNode) capa.parentNode.removeChild(capa);
    if (_activo === estado) _activo = null;
    if (typeof opts.onFin === 'function') { try { opts.onFin(); } catch (_) {} }
  }
  function onKey(e) { if (e.key === 'Escape') cerrar(); }

  function huecoVacio() {
    const w = window.innerWidth, h = window.innerHeight;
    path.setAttribute('d', `M0 0H${w}V${h}H0Z`);
  }
  function hueco(r) {
    const w = window.innerWidth, h = window.innerHeight;
    const x = Math.max(0, r.left - PAD), y = Math.max(0, r.top - PAD);
    const bw = r.width + PAD * 2, bh = r.height + PAD * 2;
    // rect exterior + rect interior redondeado (evenodd => agujero)
    const inner = `M${x + R} ${y}h${bw - 2 * R}a${R} ${R} 0 0 1 ${R} ${R}v${bh - 2 * R}a${R} ${R} 0 0 1 -${R} ${R}h-${bw - 2 * R}a${R} ${R} 0 0 1 -${R} -${R}v-${bh - 2 * R}a${R} ${R} 0 0 1 ${R} -${R}z`;
    path.setAttribute('d', `M0 0H${w}V${h}H0Z ${inner}`);
  }

  function colocarPop(r) {
    const vw = window.innerWidth, vh = window.innerHeight;
    const pw = pop.offsetWidth, ph = pop.offsetHeight;
    let top, left;
    if (!r) { // centrado
      top = Math.max(16, (vh - ph) / 2);
      left = Math.max(16, (vw - pw) / 2);
      pop.style.top = top + 'px'; pop.style.left = left + 'px';
      return;
    }
    const lado = estado.lado || 'abajo';
    const cabeAbajo = r.bottom + GAP + ph <= vh - 8;
    const cabeArriba = r.top - GAP - ph >= 8;
    const cabeDer = r.right + GAP + pw <= vw - 8;
    const cabeIzq = r.left - GAP - pw >= 8;

    if ((lado === 'der' && cabeDer) || (lado !== 'izq' && lado !== 'arriba' && lado !== 'abajo' && cabeDer)) {
      left = r.right + GAP; top = clamp(r.top + r.height / 2 - ph / 2, 8, vh - ph - 8);
    } else if (lado === 'izq' && cabeIzq) {
      left = r.left - GAP - pw; top = clamp(r.top + r.height / 2 - ph / 2, 8, vh - ph - 8);
    } else if (lado === 'arriba' && cabeArriba) {
      top = r.top - GAP - ph; left = clamp(r.left, 8, vw - pw - 8);
    } else if (cabeAbajo) {
      top = r.bottom + GAP; left = clamp(r.left, 8, vw - pw - 8);
    } else if (cabeArriba) {
      top = r.top - GAP - ph; left = clamp(r.left, 8, vw - pw - 8);
    } else if (cabeDer) {
      left = r.right + GAP; top = clamp(r.top + r.height / 2 - ph / 2, 8, vh - ph - 8);
    } else if (cabeIzq) {
      left = r.left - GAP - pw; top = clamp(r.top + r.height / 2 - ph / 2, 8, vh - ph - 8);
    } else {
      top = Math.max(16, (vh - ph) / 2); left = Math.max(16, (vw - pw) / 2);
    }
    pop.style.top = top + 'px'; pop.style.left = left + 'px';
  }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

  function targetRect() {
    const p = pasos[i];
    if (!p || !p.el) return null;
    const node = document.querySelector(p.el);
    if (!node) return null;
    return node.getBoundingClientRect();
  }

  function reposicion() {
    const r = targetRect();
    if (r) hueco(r); else huecoVacio();
    colocarPop(r);
  }

  function render() {
    const p = pasos[i];
    estado.lado = p.lado;
    pop.innerHTML = '';
    // cerrar (X)
    const x = el('div', 'position:absolute;top:10px;right:12px;font-size:19px;line-height:1;color:var(--stone,#888);cursor:pointer;', '\u00d7');
    x.onclick = cerrar; pop.appendChild(x);
    pop.appendChild(el('div', 'font-size:16px;font-weight:800;color:var(--dark,#1E3A5F);margin:0 18px 7px 0;line-height:1.2;', p.titulo || ''));
    pop.appendChild(el('div', 'font-size:13.5px;line-height:1.55;color:var(--stone,#5a6b78);', p.desc || ''));
    const fila = el('div', 'display:flex;align-items:center;gap:10px;margin-top:15px;');
    const prog = el('div', 'font-size:11px;color:var(--stone,#9aa);font-weight:600;', (i + 1) + ' de ' + pasos.length);
    fila.appendChild(prog);
    const der = el('div', 'margin-left:auto;display:flex;gap:8px;');
    if (i > 0) {
      const b = el('button', 'background:#fff;border:1px solid var(--border,#e2ddd3);color:var(--stone,#67727c);border-radius:8px;padding:7px 13px;font-size:13px;font-weight:700;cursor:pointer;font-family:var(--font,sans-serif);', 'Atrás');
      b.onclick = () => { i--; mostrar(); };
      der.appendChild(b);
    }
    const sig = el('button', 'background:var(--gold,#E0913F);border:none;color:#fff;border-radius:8px;padding:7px 16px;font-size:13px;font-weight:800;cursor:pointer;font-family:var(--font,sans-serif);', i === pasos.length - 1 ? '\u00a1Listo!' : 'Siguiente');
    sig.onclick = () => { if (i === pasos.length - 1) cerrar(); else { i++; mostrar(); } };
    der.appendChild(sig);
    fila.appendChild(der);
    pop.appendChild(fila);
  }

  function mostrar() {
    render();
    const p = pasos[i];
    const node = p && p.el ? document.querySelector(p.el) : null;
    pop.style.opacity = '0';
    const finalizar = () => {
      const r = node ? node.getBoundingClientRect() : null;
      if (r) hueco(r); else huecoVacio();
      // medir el pop ya con contenido
      colocarPop(r);
      requestAnimationFrame(() => { pop.style.opacity = '1'; });
    };
    if (node && typeof node.scrollIntoView === 'function') {
      try { node.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' }); } catch (_) {}
      setTimeout(finalizar, 320);
    } else {
      finalizar();
    }
  }

  window.addEventListener('resize', reposicion);
  window.addEventListener('keydown', onKey);
  _activo = estado;
  mostrar();
  return estado;
}

/* ---- Tours por sección (anclados a atributos data-tour en el DOM real) ---- */
const TOURS = {
  inicio: [
    { el: '[data-tour="nav-inicio"]', lado: 'der', titulo: 'Inicio', desc: 'Tu punto de partida. Cada vez que entras ves el resumen de tu consulta aquí.' },
    { el: '[data-tour="inicio-stats"]', lado: 'abajo', titulo: 'Tu consulta de un vistazo', desc: 'Pacientes, citas de hoy y próximas — lo importante del día, de un solo golpe.' },
    { el: '[data-tour="inicio-usuarios"]', lado: 'arriba', titulo: 'Quién usa tu app', desc: 'Mira cuántos de tus pacientes están usando realmente la aplicación y su actividad reciente.' },
  ],
  agenda: [
    { el: '[data-tour="nav-agenda"]', lado: 'der', titulo: 'Agenda', desc: 'Aquí organizas tus citas y atiendes en línea por videollamada, sin salir del sistema.' },
    { el: '[data-tour="sec-agenda"]', lado: 'izq', titulo: 'Tu calendario', desc: 'Agenda, reagenda y confirma citas. Tus pacientes también pueden reservar desde su portal.' },
  ],
  pacientes: [
    { el: '[data-tour="nav-pacientes"]', lado: 'der', titulo: 'Pacientes', desc: 'El corazón del sistema: administra a todos tus pacientes en un solo lugar.' },
    { el: '[data-tour="sec-pacientes"]', lado: 'izq', titulo: 'Cada expediente, completo', desc: 'Abre un paciente para ver su historia clínica, generar planes y menús con IA, su rutina, cobrarle en línea y facturar (CFDI).' },
  ],
  config: [
    { el: '[data-tour="nav-config"]', lado: 'der', titulo: 'Configuración', desc: 'Aquí dejas el sistema con tu cara.' },
    { el: '[data-tour="sec-config"]', lado: 'izq', titulo: 'Con tu propia marca', desc: 'Tu logo, tus colores y tu dominio propio. Conecta tus cobros y ajusta tus paquetes. Tus pacientes ven TU marca, no la nuestra.' },
  ],
};

export function hayRecorrido(seccion) { return !!(TOURS[seccion] && TOURS[seccion].length); }

export function recorrerSeccion(seccion, opcion) {
  opcion = opcion || {};
  if (!esPruebaAretia()) return;
  const pasos = TOURS[seccion];
  if (!pasos || !pasos.length) return;
  const key = 'aretia_tour_' + seccion + '_v1';
  if (!opcion.forzar) {
    try { if (sessionStorage.getItem(key) === '1') return; } catch (_) {}
  }
  try { sessionStorage.setItem(key, '1'); } catch (_) {}
  setTimeout(() => correrRecorrido(pasos), opcion.forzar ? 60 : 420);
}
