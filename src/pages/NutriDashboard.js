import React, { useState, useEffect, useRef, useCallback } from 'react';
import { db } from '../firebase/config';
import { collection, query, onSnapshot, orderBy, doc, setDoc } from 'firebase/firestore';
import { useAuth } from '../context/AuthContext';
import { filtroDueno } from '../utils/multiTenant';
import Agenda from '../components/Agenda';
import Topbar from '../components/Topbar';
import Pacientes from '../components/Pacientes';
import Configuracion from '../components/Configuracion';
import Novedades from '../components/Novedades';
import { NOVEDADES, NOVEDADES_ULTIMA } from '../data/novedades';
import { recorrerSeccion, esPruebaAretia, hayRecorrido } from '../utils/recorrido';

function initials(name) { return name ? name.split(' ').map(n => n[0]).join('').slice(0, 2).toUpperCase() : 'NU'; }
const SERVICIOS_NOMBRES_DEFAULT = ['Primera vez', 'Seguimiento', 'Deportivo', 'Seguimiento deportivo', 'Online', 'Deportivo online'];
// Marca por INSTANCIA: variable de entorno REACT_APP_MARCA → respaldo por dominio → Natalia.
// Natalia: sin variable y en su dominio → ES_ARETIA_D=false, MARCA_NOMBRE='Nfitness 360' (idéntico a hoy).
const _MARCA_D = (process.env.REACT_APP_MARCA || '').toLowerCase();
const _HOST_D = (typeof window !== 'undefined' && window.location && window.location.hostname) || '';
const ES_ARETIA_D = _MARCA_D ? (_MARCA_D !== 'natalia') : (_HOST_D.indexOf('sistemanutricio') !== -1 || _HOST_D.indexOf('aretia') !== -1);
const MARCA_NOMBRE = process.env.REACT_APP_MARCA_NOMBRE || (ES_ARETIA_D ? 'Aretia' : 'Nfitness 360');
const money = (n) => '$' + Math.round(n || 0).toLocaleString('es-MX');
const uid = () => Math.random().toString(36).slice(2, 9);

function primerNombre(full) {
  if (!full) return '';
  const limpio = full.replace(/^(lic\.?|nut\.?|dra?\.?|mtra?\.?)\s+/i, '').trim();
  const tokens = limpio.split(/\s+/).filter(Boolean);
  const real = tokens.find(t => t.replace(/\./g, '').length > 1);
  return real || tokens[0] || full;
}
function diasDesde(fechaStr, hoy) {
  if (!fechaStr) return null;
  const d = new Date(fechaStr + 'T00:00:00');
  if (isNaN(d)) return null;
  return Math.floor((hoy.getTime() - d.getTime()) / 86400000);
}

// ===== Cumpleaños: a partir de la fecha de nacimiento (ISO) calcula el próximo cumpleaños =====
const MESES_CORTOS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
function cumpleInfo(fnISO, hoy) {
  if (!fnISO) return null;
  const d = new Date(String(fnISO) + 'T00:00:00');
  if (isNaN(d.getTime())) return null;
  const bm = d.getMonth(), bd = d.getDate(), by = d.getFullYear();
  const h0 = new Date(hoy.getFullYear(), hoy.getMonth(), hoy.getDate());
  let next = new Date(h0.getFullYear(), bm, bd);
  if (next < h0) next = new Date(h0.getFullYear() + 1, bm, bd);
  const dias = Math.round((next.getTime() - h0.getTime()) / 86400000);
  const edadCumple = next.getFullYear() - by;
  return { dias, esHoy: dias === 0, fechaTxt: bd + ' ' + MESES_CORTOS[bm], edadCumple: (by && edadCumple > 0 && edadCumple < 130) ? edadCumple : null };
}
// Ventana de "próximos" cumpleaños que se listan (días). Fácil de ajustar.
const VENTANA_CUMPLE = 3;

export default function NutriDashboard() {
  const { user, nutriDueno } = useAuth();
  const [tab, setTab] = useState('inicio');
  const exitGuardRef = useRef(null);
  const registerExitGuard = useCallback((fn) => { exitGuardRef.current = fn || null; }, []);
  const goTab = (id) => { const g = exitGuardRef.current; if (g) g(() => setTab(id)); else setTab(id); };
  const [pacReset, setPacReset] = useState(0);
  // Clic en "Pacientes" estando ya en esa pestaña → regresa al listado (limpia el expediente abierto).
  const navClick = (id) => {
    if (id === 'pacientes' && tab === 'pacientes') {
      const g = exitGuardRef.current; const reset = () => setPacReset(n => n + 1);
      if (g) g(reset); else reset();
    } else { if (id === 'novedades') marcarNovedadesVistas(); goTab(id); }
  };
  // Recorrido guiado por sección (solo demo de Aretia). Arranca al cambiar de sección;
  // no en el primer render, para no encimarse con el aviso de bienvenida.
  const primerTab = useRef(true);
  useEffect(() => {
    if (primerTab.current) { primerTab.current = false; return; }
    recorrerSeccion(tab);
  }, [tab]);
  // "Lo nuevo": aviso y seguimiento de novedades. Se recuerda en el navegador cuál fue la última vista.
  const [novePopup, setNovePopup] = useState(false);
  const [noveVisto, setNoveVisto] = useState(() => { try { return localStorage.getItem('novedades_visto') || ''; } catch (e) { return ''; } });
  const hayNovedad = !!NOVEDADES_ULTIMA && noveVisto !== NOVEDADES_ULTIMA;
  const marcarNovedadesVistas = () => { try { localStorage.setItem('novedades_visto', NOVEDADES_ULTIMA); } catch (e) {} setNoveVisto(NOVEDADES_ULTIMA); };
  // Abre la ventana de novedades SOLA una vez cuando hay una actualización no vista.
  useEffect(() => {
    if (hayNovedad) setNovePopup(true);
    // eslint-disable-next-line
  }, []);
  const [citas, setCitas] = useState([]);
  const [pacientes, setPacientes] = useState([]);
  const [historias, setHistorias] = useState({}); // { [pacienteId]: historiaClinica } — solo para cumpleaños
  const [suscriptores, setSuscriptores] = useState([]);
  const [creditos, setCreditos] = useState([]); // saldos/compras de paquetes (creditosConsultas)
  const [cfg, setCfg] = useState({ pendientes: [], pendientesPago: [], pendientesPlan: [], precios: {}, servicios: [] });
  const [filtroRet, setFiltroRet] = useState(null);
  const [nuevoPend, setNuevoPend] = useState('');
  const [nuevoPago, setNuevoPago] = useState('');
  const [nuevoPlan, setNuevoPlan] = useState('');
  const [edit, setEdit] = useState(null); // { lista, id }
  const [editTexto, setEditTexto] = useState('');
  const [editaPrecios, setEditaPrecios] = useState(false);

  const hoy = new Date();
  const hoyKey = hoy.getFullYear() + '-' + String(hoy.getMonth() + 1).padStart(2, '0') + '-' + String(hoy.getDate()).padStart(2, '0');
  const mesKey = hoyKey.slice(0, 7);

  useEffect(() => {
    const q = query(collection(db, 'citas'), ...filtroDueno(nutriDueno), orderBy('fecha', 'asc'));
    return onSnapshot(q, snap => setCitas(snap.docs.map(d => ({ id: d.id, ...d.data() }))));
  }, [nutriDueno]);

  useEffect(() => {
    return onSnapshot(query(collection(db, 'pacientes'), ...filtroDueno(nutriDueno)), snap => setPacientes(snap.docs.map(d => ({ id: d.id, ...d.data() }))));
  }, [nutriDueno]);

  // Historias clínicas (solo-nutrióloga): se usan ÚNICAMENTE para los cumpleaños
  // (la fecha de nacimiento vive en historias/{id}.datos.fechaNacimiento, no en el doc del paciente).
  useEffect(() => {
    return onSnapshot(query(collection(db, 'historias'), ...filtroDueno(nutriDueno)),
      snap => { const m = {}; snap.docs.forEach(d => { m[d.id] = d.data(); }); setHistorias(m); },
      () => setHistorias({}));
  }, [nutriDueno]);

  // Usuarios de la app (colección `suscriptores`): trae correo, creado y ultimoAcceso.
  useEffect(() => {
    return onSnapshot(query(collection(db, 'suscriptores'), ...filtroDueno(nutriDueno)),
      snap => setSuscriptores(snap.docs.map(d => ({ id: d.id, ...d.data() }))),
      () => setSuscriptores([]));
  }, [nutriDueno]);

  // Compras de paquetes / saldos (colección `creditosConsultas`): para el ingreso REAL cobrado.
  useEffect(() => {
    return onSnapshot(query(collection(db, 'creditosConsultas'), ...filtroDueno(nutriDueno)),
      snap => setCreditos(snap.docs.map(d => ({ id: d.id, ...d.data() }))),
      () => setCreditos([]));
  }, [nutriDueno]);

  useEffect(() => {
    return onSnapshot(doc(db, 'config', 'dashboard'), snap => {
      const d = snap.exists() ? snap.data() : {};
      setCfg({ pendientes: Array.isArray(d.pendientes) ? d.pendientes : [], pendientesPago: Array.isArray(d.pendientesPago) ? d.pendientesPago : [], pendientesPlan: Array.isArray(d.pendientesPlan) ? d.pendientesPlan : [], precios: d.precios || {}, servicios: Array.isArray(d.servicios) ? d.servicios : [] });
    });
  }, []);

  const guardarCfg = async (patch) => {
    const next = { pendientes: cfg.pendientes, pendientesPago: cfg.pendientesPago, pendientesPlan: cfg.pendientesPlan, precios: cfg.precios, servicios: cfg.servicios, ...patch };
    setCfg(next);
    try { await setDoc(doc(db, 'config', 'dashboard'), next, { merge: true }); } catch (e) { /* no bloquear UI */ }
  };

  // ---- Citas ----
  const citasHoy = citas.filter(c => c.fecha === hoyKey && c.estado !== 'cancelada').sort((a, b) => (a.hora || '').localeCompare(b.hora || ''));
  const proximas = citas.filter(c => c.fecha >= hoyKey && c.estado !== 'cancelada').length;

  // ---- Cumpleaños (solo-nutrióloga): cruza pacientes con su fecha de nacimiento ----
  const cumples = pacientes.map(p => {
    const h = historias[p.id];
    const fn = h && h.datos ? h.datos.fechaNacimiento : '';
    const info = cumpleInfo(fn, hoy);
    if (!info || info.dias > VENTANA_CUMPLE) return null;
    return {
      id: p.id,
      nombre: p.nombre || (h && h.datos && h.datos.nombre) || '—',
      codigo: p.codigo || p.pacienteNo || (h && h.datos && h.datos.pacienteNo) || '',
      ...info,
    };
  }).filter(Boolean).sort((a, b) => a.dias - b.dias);
  const cumpleHoy = cumples.filter(c => c.esHoy);
  const cumpleProx = cumples.filter(c => !c.esHoy);

  // ---- Usuarios activos (los que realmente usan la app, por último acceso) ----
  const ahoraMs = Date.now();
  const UN_DIA = 86400000;
  const accesoMs = (s) => Number(s.ultimoAcceso) || 0;
  const usuTotal = suscriptores.length;
  const usuHoy = suscriptores.filter(s => accesoMs(s) > 0 && (ahoraMs - accesoMs(s)) < UN_DIA).length;
  const usu7 = suscriptores.filter(s => accesoMs(s) > 0 && (ahoraMs - accesoMs(s)) < 7 * UN_DIA).length;
  const usu30 = suscriptores.filter(s => accesoMs(s) > 0 && (ahoraMs - accesoMs(s)) < 30 * UN_DIA).length;
  const usuNuevos30 = suscriptores.filter(s => (Number(s.creado) || 0) > (ahoraMs - 30 * UN_DIA)).length;

  // ---- Pendientes (checklist) ----
  const addPendiente = () => {
    const t = nuevoPend.trim();
    if (!t) return;
    guardarCfg({ pendientes: [...cfg.pendientes, { id: uid(), texto: t, hecho: false }] });
    setNuevoPend('');
  };
  const togglePend = (id) => guardarCfg({ pendientes: cfg.pendientes.map(p => p.id === id ? { ...p, hecho: !p.hecho } : p) });
  const delPend = (id) => guardarCfg({ pendientes: cfg.pendientes.filter(p => p.id !== id) });

  // ---- Pendientes de pago (misma mecánica, lista aparte) ----
  const addPago = () => {
    const t = nuevoPago.trim();
    if (!t) return;
    guardarCfg({ pendientesPago: [...(cfg.pendientesPago || []), { id: uid(), texto: t, hecho: false }] });
    setNuevoPago('');
  };
  const togglePago = (id) => guardarCfg({ pendientesPago: (cfg.pendientesPago || []).map(p => p.id === id ? { ...p, hecho: !p.hecho } : p) });
  const delPago = (id) => guardarCfg({ pendientesPago: (cfg.pendientesPago || []).filter(p => p.id !== id) });

  // ---- Planes pendientes (misma mecánica, lista aparte) ----
  const addPlan = () => {
    const t = nuevoPlan.trim();
    if (!t) return;
    guardarCfg({ pendientesPlan: [...(cfg.pendientesPlan || []), { id: uid(), texto: t, hecho: false }] });
    setNuevoPlan('');
  };
  const togglePlan = (id) => guardarCfg({ pendientesPlan: (cfg.pendientesPlan || []).map(p => p.id === id ? { ...p, hecho: !p.hecho } : p) });
  const delPlan = (id) => guardarCfg({ pendientesPlan: (cfg.pendientesPlan || []).filter(p => p.id !== id) });

  // ---- Edición en línea (para ambas listas) ----
  const startEdit = (lista, p) => { setEdit({ lista, id: p.id }); setEditTexto(p.texto); };
  const cancelEdit = () => setEdit(null);
  const saveEdit = () => {
    if (!edit) return;
    const key = edit.lista === 'pago' ? 'pendientesPago' : (edit.lista === 'plan' ? 'pendientesPlan' : 'pendientes');
    const t = editTexto.trim();
    const arr = (cfg[key] || []).map(p => p.id === edit.id ? { ...p, texto: t || p.texto } : p);
    guardarCfg({ [key]: arr });
    setEdit(null);
  };

  // Fila de pendiente reutilizable (con edición en línea).
  const filaPend = (lista, p, onToggle, onDel) => {
    const enEdicion = edit && edit.lista === lista && edit.id === p.id;
    return (
      <div key={p.id} style={D.pendRow}>
        <button onClick={() => onToggle(p.id)} style={{ ...D.check, ...(p.hecho ? D.checkOn : {}) }}>{p.hecho ? '✓' : ''}</button>
        {enEdicion
          ? <input autoFocus style={D.pendEditIn} value={editTexto}
              onChange={e => setEditTexto(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') saveEdit(); if (e.key === 'Escape') cancelEdit(); }}
              onBlur={saveEdit} />
          : <span onClick={() => startEdit(lista, p)} title="Clic para editar"
              style={{ flex: 1, fontSize: 13.5, color: 'var(--dark)', cursor: 'text', textDecoration: p.hecho ? 'line-through' : 'none', opacity: p.hecho ? 0.5 : 1 }}>{p.texto}</span>}
        {!enEdicion && <button onClick={() => startEdit(lista, p)} style={D.pendEdit} title="Editar">✎</button>}
        <button onClick={() => onDel(p.id)} style={D.pendDel} title="Eliminar">×</button>
      </div>
    );
  };

  // ---- Financiero (mes actual) — SOLO lo COBRADO de verdad ----
  // Antes se contaba TODA cita agendada × precio, lo que inflaba (incluía no pagadas
  // y las cubiertas por paquete, que ya se cobraron aparte). Ahora el ingreso = paquetes
  // vendidos en el mes (su monto real) + consultas SUELTAS realmente pagadas en línea.
  const citasMes = citas.filter(c => (c.fecha || '').slice(0, 7) === mesKey && c.estado !== 'cancelada');
  const conteoTipo = {};
  citasMes.forEach(c => { const t = c.tipoNombre || c.motivo || 'Otro'; conteoTipo[t] = (conteoTipo[t] || 0) + 1; });
  const precios = cfg.precios || {};
  const serviciosNombres = (cfg.servicios && cfg.servicios.length) ? cfg.servicios.map(s => s.nombre) : SERVICIOS_NOMBRES_DEFAULT;

  // Consultas sueltas pagadas en línea (estadoPago 'pagado' y SIN paquete): ingreso real por tipo.
  const ingresoTipo = {};
  let nCitasSueltas = 0, ingresoCitasSueltas = 0;
  citasMes.forEach(c => {
    if (c.estadoPago !== 'pagado' || c.loteId) return; // solo pagos individuales confirmados
    const t = c.tipoNombre || c.motivo || 'Otro';
    const p = precios[t] || 0;
    ingresoTipo[t] = (ingresoTipo[t] || 0) + p;
    ingresoCitasSueltas += p; nCitasSueltas++;
  });
  // Paquetes vendidos este mes: monto real de cada lote comprado dentro del mes (cualquier origen).
  let nPaquetes = 0, ingresoPaquetes = 0;
  (creditos || []).forEach(cr => {
    (cr.lotes || []).forEach(l => {
      if (!l || String(l.fecha || '').slice(0, 7) !== mesKey) return;
      nPaquetes++;
      const m = Number(l.monto);
      if (isFinite(m) && m > 0) ingresoPaquetes += m;
    });
  });
  const ingresoMes = ingresoCitasSueltas + ingresoPaquetes;
  // Tabla por tipo: la actividad (n citas) y el ingreso REAL de consultas sueltas de ese tipo.
  const porServicio = Object.keys(conteoTipo).map(t => ({ tipo: t, n: conteoTipo[t], ingreso: ingresoTipo[t] || 0 }))
    .sort((a, b) => b.n - a.n);
  const masVende = Object.keys(conteoTipo).sort((a, b) => conteoTipo[b] - conteoTipo[a])[0];
  const hayPrecios = serviciosNombres.some(s => (precios[s] || 0) > 0);
  const hayDatosFin = hayPrecios || ingresoPaquetes > 0 || nPaquetes > 0;

  // ---- Retención (semáforo por fecha del último PLAN generado) ----
  // El reloj de "regreso a consulta" arranca el día en que se generó el plan completo
  // (entrada más reciente en p.planes): ese día se le envió la información al paciente.
  const retencion = pacientes.map(p => {
    const planes = Array.isArray(p.planes) ? p.planes : [];
    let ult = null;
    planes.forEach(pl => { if (pl && pl.fecha && (!ult || pl.fecha > ult)) ult = pl.fecha; });
    const d = diasDesde(ult, hoy);
    let color;
    if (d === null) color = 'sinplan';        // aún no tiene plan completo: no cuenta como inactivo
    else if (d <= 30) color = 'verde';
    else if (d <= 45) color = 'amarillo';
    else color = 'rojo';
    return { nombre: p.nombre || '—', ult, dias: d, color };
  }).sort((a, b) => (a.dias === null ? 99999 : a.dias) - (b.dias === null ? 99999 : b.dias));
  const cuenta = { verde: 0, amarillo: 0, rojo: 0, sinplan: 0 };
  retencion.forEach(r => { cuenta[r.color]++; });
  const totalPac = pacientes.length;
  const conPlan = cuenta.verde + cuenta.amarillo + cuenta.rojo;
  const pctRetencion = conPlan ? Math.round(cuenta.verde * 100 / conPlan) : 0;

  // ---- Pacientes por objetivo ----
  const porObjetivo = {};
  pacientes.forEach(p => { const o = (p.objetivo || '').trim() || 'Sin objetivo'; porObjetivo[o] = (porObjetivo[o] || 0) + 1; });
  const objetivos = Object.keys(porObjetivo).map(o => ({ obj: o, n: porObjetivo[o] })).sort((a, b) => b.n - a.n);
  const maxObj = objetivos.reduce((m, o) => Math.max(m, o.n), 0) || 1;

  const COLOR = { verde: '#9AB9AD', amarillo: '#CDA788', rojo: '#B0593F', sinplan: '#C9BFB4' };
  const retFiltrada = filtroRet ? retencion.filter(r => r.color === filtroRet) : retencion;
  const semBtn = (color, label) => (
    <div
      onClick={() => setFiltroRet(f => (f === color ? null : color))}
      title="Filtrar pacientes de esta categoría"
      style={{ ...D.semItem, cursor: 'pointer', padding: '3px 10px', borderRadius: 999, background: filtroRet === color ? 'var(--cream)' : 'transparent', fontWeight: filtroRet === color ? 700 : 400 }}
    >
      <span style={{ ...D.dot, background: COLOR[color] }} /> {cuenta[color]} {label}
    </div>
  );

  // Fila de un cumpleaños (avatar + nombre + edad + cuándo).
  const cumpleRow = (c, destacado) => (
    <div key={c.id} style={{ display: 'flex', alignItems: 'center', gap: 11, padding: destacado ? '5px 0' : '9px 0', borderBottom: destacado ? 'none' : '0.5px solid var(--border)' }}>
      <div style={{ ...D.cumpleAv, ...(destacado ? D.cumpleAvHoy : {}) }}>{initials(c.nombre)}</div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--dark)', lineHeight: 1.2 }}>{c.nombre}</div>
        <div style={{ fontSize: 11.5, color: 'var(--stone)' }}>
          {c.edadCumple ? 'Cumple ' + c.edadCumple + ' años' : 'Cumpleaños'}{c.codigo ? ' · ' + c.codigo : ''}
        </div>
      </div>
      {!destacado && (
        <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--stone)', textAlign: 'right', whiteSpace: 'nowrap' }}>
          {c.fechaTxt}<br />{c.dias === 1 ? 'mañana' : 'en ' + c.dias + ' días'}
        </div>
      )}
    </div>
  );

  const CitaItem = ({ c }) => (
    <div style={{ borderBottom: '0.5px solid var(--border)', paddingBottom: '0.75rem', marginBottom: '0.75rem' }}>
      <div className="cita-item" style={{ paddingBottom: 0, marginBottom: 0, borderBottom: 'none' }}>
        <div className="cita-hora">{c.hora}</div>
        <div style={{ flex: 1 }}>
          <div className="cita-nombre">{c.pacienteNombre}</div>
          <div className="cita-motivo">{(c.tipoNombre || c.motivo)}{c.objetivo ? ' · ' + c.objetivo : ''}</div>
        </div>
        <span className={`badge b-${c.estado === 'confirmada' ? 'confirm' : c.estado === 'cancelada' ? 'cancel' : 'pending'}`}>{c.estado}</span>
      </div>
    </div>
  );

  const tabs = [
    { id: 'inicio', label: 'Inicio', icon: <svg viewBox="0 0 24 24" strokeWidth="1.5" fill="none"><path strokeLinecap="round" strokeLinejoin="round" d="M2.25 12l8.954-8.955a1.126 1.126 0 011.591 0L21.75 12M4.5 9.75v10.125c0 .621.504 1.125 1.125 1.125H9.75v-4.875c0-.621.504-1.125 1.125-1.125h2.25c.621 0 1.125.504 1.125 1.125V21h4.125c.621 0 1.125-.504 1.125-1.125V9.75M8.25 21h8.25" /></svg> },
    { id: 'agenda', label: 'Agenda', icon: <svg viewBox="0 0 24 24" strokeWidth="1.5" fill="none"><path strokeLinecap="round" strokeLinejoin="round" d="M6.75 3v2.25M17.25 3v2.25M3 18.75V7.5a2.25 2.25 0 012.25-2.25h13.5A2.25 2.25 0 0121 7.5v11.25m-18 0A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75m-18 0v-7.5A2.25 2.25 0 015.25 9h13.5A2.25 2.25 0 0121 11.25v7.5" /></svg> },
    { id: 'pacientes', label: 'Pacientes', icon: <svg viewBox="0 0 24 24" strokeWidth="1.5" fill="none"><path strokeLinecap="round" strokeLinejoin="round" d="M15 19.128a9.38 9.38 0 002.625.372 9.337 9.337 0 004.121-.952 4.125 4.125 0 00-7.533-2.493M15 19.128v-.003c0-1.113-.285-2.16-.786-3.07M15 19.128v.106A12.318 12.318 0 018.624 21c-2.331 0-4.512-.645-6.374-1.766l-.001-.109a6.375 6.375 0 0111.964-3.07M12 6.375a3.375 3.375 0 11-6.75 0 3.375 3.375 0 016.75 0zm8.25 2.25a2.625 2.625 0 11-5.25 0 2.625 2.625 0 015.25 0z" /></svg> },
    { id: 'novedades', label: 'Lo nuevo', icon: <svg viewBox="0 0 24 24" strokeWidth="1.5" fill="none"><path strokeLinecap="round" strokeLinejoin="round" d="M11.48 3.5a.6.6 0 011.04 0l2.1 5.05 5.46.44a.6.6 0 01.34 1.05l-4.16 3.56 1.27 5.33a.6.6 0 01-.9.65L12 16.88l-4.73 2.9a.6.6 0 01-.9-.65l1.27-5.33-4.16-3.56a.6.6 0 01.34-1.05l5.46-.44 2.1-5.05z"/></svg> },
  ];

  const navEl = (
    <nav className="bottomnav">
      {tabs.map(t => (
        <button key={t.id} data-tour={`nav-${t.id}`} className={`nav-item${tab === t.id ? ' active' : ''}`} onClick={() => navClick(t.id)} style={{ position: 'relative' }}>
          {t.icon}
          <span>{t.label}</span>
          {t.id === 'novedades' && hayNovedad && (
            <span style={{ position: 'absolute', top: 4, left: '50%', marginLeft: 6, width: 8, height: 8, borderRadius: '50%', background: 'var(--gold)' }} />
          )}
        </button>
      ))}
      <div className="nav-spacer" />
      <button data-tour="nav-config" className={`nav-item${tab === 'config' ? ' active' : ''}`} onClick={() => goTab('config')}>
        <svg viewBox="0 0 24 24" strokeWidth="1.5" fill="none" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" d="M9.594 3.94c.09-.542.56-.94 1.11-.94h2.593c.55 0 1.02.398 1.11.94l.213 1.281c.063.374.313.686.645.87.074.04.147.083.22.127.324.196.72.257 1.076.124l1.217-.456a1.125 1.125 0 011.37.49l1.296 2.247a1.125 1.125 0 01-.26 1.431l-1.003.827c-.293.241-.438.613-.43.992a6.759 6.759 0 010 .255c-.008.378.137.75.43.991l1.004.827c.424.35.534.955.26 1.43l-1.298 2.247a1.125 1.125 0 01-1.369.491l-1.217-.456c-.355-.133-.75-.072-1.076.124a6.57 6.57 0 01-.22.128c-.331.183-.581.495-.644.869l-.213 1.281c-.09.543-.56.94-1.11.94h-2.594c-.55 0-1.019-.397-1.11-.94l-.213-1.28c-.062-.375-.312-.687-.644-.87a6.52 6.52 0 01-.22-.128c-.325-.196-.72-.257-1.076-.124l-1.217.456a1.125 1.125 0 01-1.369-.49l-1.297-2.247a1.125 1.125 0 01.26-1.431l1.004-.827c.292-.24.437-.613.43-.991a6.932 6.932 0 010-.255c.007-.38-.138-.751-.43-.992l-1.004-.827a1.125 1.125 0 01-.26-1.43l1.297-2.248a1.125 1.125 0 011.37-.49l1.216.456c.356.133.751.072 1.076-.124.072-.044.146-.086.22-.128.332-.183.582-.495.644-.869l.214-1.281z" /><path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" /></svg>
        <span>Configuración</span>
      </button>
      <button className={`nav-item${tab === 'perfil' ? ' active' : ''}`} onClick={() => goTab('perfil')}>
        <svg viewBox="0 0 24 24" strokeWidth="1.5" fill="none"><path strokeLinecap="round" strokeLinejoin="round" d="M15.75 6a3.75 3.75 0 11-7.5 0 3.75 3.75 0 017.5 0zM4.501 20.118a7.5 7.5 0 0114.998 0A17.933 17.933 0 0112 21.75c-2.676 0-5.216-.584-7.499-1.632z" /></svg>
        <span>Mi perfil</span>
      </button>
    </nav>
  );

  return (
    <div className="app">
      <Topbar role="nutriologa" user={user} onPerfil={() => goTab('perfil')} />

      <div className="content">
        {tab === 'inicio' && (
          <>
            <h1 style={D.saludo}>¡Hola, {primerNombre(user?.displayName) || (ES_ARETIA_D ? 'nutrióloga' : 'Natalia')}!</h1>

            <div className="stats" data-tour="inicio-stats">
              <div className="stat"><div className="stat-num">{totalPac}</div><div className="stat-lbl">Pacientes</div></div>
              <div className="stat"><div className="stat-num">{citasHoy.length}</div><div className="stat-lbl">Citas hoy</div></div>
              <div className="stat"><div className="stat-num">{proximas}</div><div className="stat-lbl">Próximas</div></div>
              <div className="stat"><div className="stat-num">{citas.filter(c => c.estado !== 'cancelada').length}</div><div className="stat-lbl">Total citas</div></div>
            </div>

            {/* Cumpleaños de pacientes (solo-nutrióloga). La tarjeta SIEMPRE se muestra;
                si nadie cumple en la ventana, lo indica explícitamente. */}
            {(
              <div className="card">
                <div className="card-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}><span aria-hidden>🎂</span> Cumpleaños</div>
                {cumpleHoy.length > 0 && (
                  <div style={D.cumpleHoyBox}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                      <span style={{ fontSize: 10, textTransform: 'uppercase', letterSpacing: '0.08em', fontWeight: 700, color: 'var(--gold)' }}>Hoy</span>
                      <span style={D.cumpleBadge}>🎉 ¡Hoy!</span>
                    </div>
                    {cumpleHoy.map(c => cumpleRow(c, true))}
                  </div>
                )}
                {cumpleHoy.length === 0 && (
                  <div style={{ fontSize: 12.5, color: 'var(--stone)', marginBottom: cumpleProx.length > 0 ? 8 : 0 }}>{cumpleProx.length > 0 ? 'Nadie cumple hoy 🎈' : 'Nadie cumple años en los próximos ' + VENTANA_CUMPLE + ' días 🎈'}</div>
                )}
                {cumpleProx.length > 0 && (
                  <>
                    <div style={{ fontSize: 10, textTransform: 'uppercase', letterSpacing: '0.08em', fontWeight: 700, color: 'var(--gold)', margin: '4px 0 2px' }}>Próximos</div>
                    {cumpleProx.map(c => cumpleRow(c, false))}
                  </>
                )}
                <div style={{ fontSize: 10.5, color: 'var(--stone)', marginTop: 10 }}>Próximos {VENTANA_CUMPLE} días · solo pacientes con fecha de nacimiento registrada.</div>
              </div>
            )}

            <div className="card" data-tour="inicio-usuarios">
              <div className="card-title">Usuarios de la app</div>
              <div style={{ fontSize: 11, color: 'var(--stone)', marginTop: -6, marginBottom: 14 }}>Usuarios que realmente usan la app, según su último acceso.</div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0,1fr))', gap: 10 }}>
                {[
                  { n: usuHoy, l: 'Activos hoy', hi: true },
                  { n: usu7, l: 'Últimos 7 días', hi: false },
                  { n: usu30, l: 'Últimos 30 días', hi: true },
                  { n: usuTotal, l: 'Registrados', hi: false },
                ].map((u, i) => (
                  <div key={i} style={{ background: u.hi ? 'rgba(205,167,136,0.14)' : 'var(--cream)', border: '1px solid var(--border)', borderRadius: 12, padding: '12px 10px', textAlign: 'center' }}>
                    <div style={{ fontSize: 26, fontWeight: 800, color: u.hi ? 'var(--gold)' : 'var(--dark)', lineHeight: 1.1 }}>{u.n}</div>
                    <div style={{ fontSize: 10.5, color: 'var(--stone)', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.3px', marginTop: 4 }}>{u.l}</div>
                  </div>
                ))}
              </div>
              <div style={{ fontSize: 12, color: 'var(--stone)', marginTop: 12 }}>
                Nuevos en los últimos 30 días: <b style={{ color: 'var(--dark)' }}>{usuNuevos30}</b>
                {usuTotal > 0 && <> · Inactivos (+30 días sin entrar): <b style={{ color: 'var(--dark)' }}>{usuTotal - usu30}</b></>}
              </div>
            </div>

            <div style={{ ...D.grid2, gridTemplateColumns: 'repeat(2, minmax(0,1fr))' }}>
              {/* Citas de hoy */}
              <div className="card">
                <div className="card-title">Citas de hoy</div>
                {citasHoy.length === 0
                  ? <div className="empty-state">Sin citas programadas para hoy</div>
                  : citasHoy.map(c => <CitaItem key={c.id} c={c} />)}
              </div>

              {/* Pendientes */}
              <div className="card">
                <div className="card-title">Pendientes</div>
                <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
                  <input style={D.pendInput} value={nuevoPend} onChange={e => setNuevoPend(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter') addPendiente(); }} placeholder="Escribe una tarea y Enter…" />
                  <button style={D.addBtn} onClick={addPendiente}>+</button>
                </div>
                {cfg.pendientes.length === 0
                  ? <div className="empty-state">Sin pendientes. ¡Todo al día!</div>
                  : cfg.pendientes.map(p => filaPend('pend', p, togglePend, delPend))}
              </div>

              {/* Pendientes de pago */}
              <div className="card">
                <div className="card-title">Pendientes de pago</div>
                <div style={{ fontSize: 11, color: 'var(--stone)', marginTop: -6, marginBottom: 12 }}>Nombra cada bullet con la persona que debe. Marca cuando ya pagó.</div>
                <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
                  <input style={D.pendInput} value={nuevoPago} onChange={e => setNuevoPago(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter') addPago(); }} placeholder="Nombre de quien debe…" />
                  <button style={D.addBtn} onClick={addPago}>+</button>
                </div>
                {(!cfg.pendientesPago || cfg.pendientesPago.length === 0)
                  ? <div className="empty-state">Sin pendientes de pago.</div>
                  : cfg.pendientesPago.map(p => filaPend('pago', p, togglePago, delPago))}
              </div>

              {/* Planes pendientes */}
              <div className="card">
                <div className="card-title">Planes pendientes</div>
                <div style={{ fontSize: 11, color: 'var(--stone)', marginTop: -6, marginBottom: 12 }}>Planes por elaborar o entregar. Marca cuando ya esté listo.</div>
                <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
                  <input style={D.pendInput} value={nuevoPlan} onChange={e => setNuevoPlan(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter') addPlan(); }} placeholder="Escribe un plan por hacer y Enter…" />
                  <button style={D.addBtn} onClick={addPlan}>+</button>
                </div>
                {(!cfg.pendientesPlan || cfg.pendientesPlan.length === 0)
                  ? <div className="empty-state">Sin planes pendientes.</div>
                  : cfg.pendientesPlan.map(p => filaPend('plan', p, togglePlan, delPlan))}
              </div>
            </div>

            {/* Resumen financiero */}
            <div className="card">
              <div style={D.cardHeadRow}>
                <div className="card-title" style={{ marginBottom: 0 }}>Resumen financiero · {mesKey}</div>
                <button style={D.linkBtn} onClick={() => setEditaPrecios(v => !v)}>{editaPrecios ? 'Cerrar' : 'Editar precios'}</button>
              </div>

              {editaPrecios && (
                <div style={D.preciosBox}>
                  <div style={{ fontSize: 12, color: 'var(--stone)', marginBottom: 8 }}>Precio por tipo de consulta (MXN). Los ingresos cuentan solo lo cobrado: paquetes vendidos + consultas sueltas pagadas.</div>
                  {serviciosNombres.map(s => (
                    <div key={s} style={D.precioRow}>
                      <span style={{ flex: 1, fontSize: 13, color: 'var(--dark)' }}>{s}</span>
                      <span style={{ color: 'var(--stone)', fontSize: 13 }}>$</span>
                      <input style={D.precioInput} inputMode="numeric" value={precios[s] || ''}
                        onChange={e => guardarCfg({ precios: { ...precios, [s]: parseFloat(e.target.value) || 0 } })} placeholder="0" />
                    </div>
                  ))}
                </div>
              )}

              {!hayDatosFin && !editaPrecios ? (
                <div className="empty-state">Define el precio de cada consulta (botón “Editar precios”) para ver tus ingresos.</div>
              ) : (
                <>
                  <div style={D.finTop}>
                    <div style={D.finBig}>
                      <div style={D.finBigNum}>{money(ingresoMes)}</div>
                      <div style={D.finBigLbl}>Ingresos del mes (cobrado)</div>
                    </div>
                    <div style={D.finBig}>
                      <div style={D.finBigNum}>{masVende || '—'}</div>
                      <div style={D.finBigLbl}>Consulta más frecuente{masVende ? ` (${conteoTipo[masVende]})` : ''}</div>
                    </div>
                  </div>
                  <div style={{ marginTop: 4, fontSize: 12.5, color: 'var(--stone)', lineHeight: 1.5 }}>
                    Paquetes vendidos: <b style={{ color: 'var(--dark)' }}>{nPaquetes}</b> · {money(ingresoPaquetes)}
                    &nbsp;·&nbsp; Consultas sueltas pagadas: <b style={{ color: 'var(--dark)' }}>{nCitasSueltas}</b> · {money(ingresoCitasSueltas)}
                  </div>
                  <div style={{ marginTop: 6 }}>
                    {porServicio.length === 0
                      ? <div className="empty-state">Sin consultas este mes.</div>
                      : porServicio.map(s => (
                        <div key={s.tipo} style={D.svcRow}>
                          <span style={{ flex: 1, fontSize: 13, color: 'var(--dark)' }}>{s.tipo}</span>
                          <span style={{ fontSize: 12, color: 'var(--stone)', width: 70, textAlign: 'right' }}>{s.n} citas</span>
                          <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--dark)', width: 90, textAlign: 'right', fontFamily: 'var(--font)' }}>{money(s.ingreso)}</span>
                        </div>
                      ))}
                  </div>
                </>
              )}
            </div>

            <div style={D.grid2}>
              {/* Retención */}
              <div className="card">
                <div className="card-title">Retención de pacientes</div>
                <div style={D.semaforo}>
                  {semBtn('verde', 'activos')}
                  {semBtn('amarillo', '+30 días')}
                  {semBtn('rojo', '+45 días')}
                  {cuenta.sinplan > 0 && semBtn('sinplan', 'sin plan')}
                </div>
                <div style={D.retPct}><b style={{ fontFamily: 'var(--font)', fontSize: 26, fontWeight: 800 }}>{pctRetencion}%</b> de retención <span style={{ color: 'var(--stone)' }}>(de pacientes con plan)</span></div>
                <div style={{ marginTop: 10, maxHeight: 220, overflowY: 'auto' }}>
                  {retencion.length === 0
                    ? <div className="empty-state">Aún no hay pacientes registrados.</div>
                    : retFiltrada.length === 0
                      ? <div className="empty-state">No hay pacientes en esta categoría.</div>
                      : retFiltrada.map((r, i) => (
                        <div key={i} style={D.retRow}>
                          <span style={{ ...D.dot, background: COLOR[r.color] }} />
                          <span style={{ flex: 1, fontSize: 13, color: 'var(--dark)' }}>{r.nombre}</span>
                          <span style={{ fontSize: 11.5, color: 'var(--stone)' }}>{r.dias === null ? 'Sin plan aún' : r.dias <= 0 ? 'Plan de hoy' : `Hace ${r.dias} días`}</span>
                        </div>
                      ))}
                </div>
              </div>

              {/* Pacientes por objetivo */}
              <div className="card">
                <div className="card-title">Pacientes por objetivo</div>
                {objetivos.length === 0
                  ? <div className="empty-state">Aún no hay pacientes registrados.</div>
                  : objetivos.map((o, i) => (
                    <div key={i} style={{ marginBottom: 11 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, color: 'var(--dark)', marginBottom: 4 }}>
                        <span>{o.obj}</span><span style={{ fontWeight: 700, fontFamily: 'var(--font)' }}>{o.n}</span>
                      </div>
                      <div style={D.barTrack}><div style={{ ...D.barFill, width: (o.n / maxObj * 100) + '%' }} /></div>
                    </div>
                  ))}
              </div>
            </div>
          </>
        )}
        {tab === 'agenda' && <div data-tour="sec-agenda"><Agenda isNutri={true} /></div>}
        {tab === 'pacientes' && <div data-tour="sec-pacientes"><Pacientes onRegisterExitGuard={registerExitGuard} resetToList={pacReset} /></div>}
        {tab === 'novedades' && <Novedades />}
        {tab === 'config' && <div data-tour="sec-config"><Configuracion /></div>}
        {tab === 'perfil' && (
          <div className="card">
            <div className="card-title">Mi perfil</div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 14, marginBottom: 16 }}>
              <div className="pac-avatar">{initials(user?.displayName || (ES_ARETIA_D ? 'Aretia' : 'Natalia Flores'))}</div>
              <div>
                <div style={{ fontSize: 16, fontWeight: 700, color: 'var(--dark)' }}>{user?.displayName || (ES_ARETIA_D ? 'Nutrióloga' : 'Lic. N. Natalia Flores')}</div>
                <div style={{ fontSize: 12, color: 'var(--stone)', marginTop: 2 }}>{user?.email}</div>
              </div>
            </div>
            <div style={{ fontSize: 12.5, color: 'var(--stone)', lineHeight: 1.6 }}>Panel de la nutrióloga · {MARCA_NOMBRE}. Desde aquí gestionas tu agenda, tus pacientes y sus expedientes.</div>
          </div>
        )}
      </div>

      {novePopup && NOVEDADES[0] && (
        <div onClick={() => { setNovePopup(false); marcarNovedadesVistas(); }} style={{ position: 'fixed', inset: 0, background: 'rgba(15,25,40,0.55)', zIndex: 3000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 18 }}>
          <div onClick={e => e.stopPropagation()} style={{ background: '#fff', borderRadius: 18, width: '100%', maxWidth: 440, overflow: 'hidden', boxShadow: '0 24px 70px rgba(0,0,0,0.35)', maxHeight: '88vh', display: 'flex', flexDirection: 'column', fontFamily: 'var(--font)' }}>
            <div style={{ background: 'var(--dark)', color: '#fff', padding: '18px 20px', display: 'flex', alignItems: 'center', gap: 11 }}>
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="var(--gold)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}><path d="M12 2l2.4 6.9L21 9.3l-5.4 4.3L17.6 21 12 16.9 6.4 21l2-7.4L3 9.3l6.6-.4z"/></svg>
              <div><div style={{ fontSize: 17, fontWeight: 800 }}>¡Novedades del sistema!</div><div style={{ fontSize: 11.5, color: '#9FB8D4', marginTop: 2 }}>{NOVEDADES[0].fecha}</div></div>
            </div>
            <div style={{ padding: '14px 20px 4px', overflow: 'auto' }}>
              {(NOVEDADES[0].puntos || []).map((p, i) => (
                <div key={i} style={{ display: 'flex', gap: 10, padding: '6px 0' }}>
                  <span style={{ color: '#2E8B57', fontWeight: 800, flexShrink: 0, lineHeight: 1.45 }}>✓</span>
                  <div><div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--dark)' }}>{p.t}</div><div style={{ fontSize: 12.5, color: 'var(--stone)', lineHeight: 1.45, marginTop: 1 }}>{p.d}</div></div>
                </div>
              ))}
            </div>
            <div style={{ padding: '14px 20px 18px', borderTop: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
              <button onClick={() => { setNovePopup(false); marcarNovedadesVistas(); goTab('novedades'); }} style={{ background: 'transparent', border: 'none', color: 'var(--gold)', fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: 'var(--font)' }}>Ver todas</button>
              <button onClick={() => { setNovePopup(false); marcarNovedadesVistas(); }} style={{ background: 'var(--dark)', color: '#fff', border: 'none', borderRadius: 10, padding: '10px 20px', fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: 'var(--font)' }}>Entendido</button>
            </div>
          </div>
        </div>
      )}
      {navEl}
      {esPruebaAretia() && hayRecorrido(tab) && (
        <button type="button" onClick={() => recorrerSeccion(tab, { forzar: true })} title="Ver recorrido de esta sección"
          style={{ position: 'fixed', right: 18, bottom: 84, width: 46, height: 46, borderRadius: '50%', background: 'var(--gold)', color: '#fff', border: 'none', fontSize: 22, fontWeight: 800, cursor: 'pointer', boxShadow: '0 10px 24px rgba(0,0,0,0.25)', zIndex: 1500, fontFamily: 'var(--font)' }}>?</button>
      )}
    </div>
  );
}

const D = {
  saludo: { fontSize: 30, fontWeight: 800, color: 'var(--dark)', margin: '4px 4px 16px', fontFamily: 'var(--font)', letterSpacing: 0.2 },
  grid2: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 14, marginBottom: 14 },
  cardHeadRow: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14, gap: 10 },
  linkBtn: { background: 'transparent', border: 'none', color: 'var(--gold)', fontSize: 12.5, fontWeight: 700, cursor: 'pointer', fontFamily: 'var(--font)' },
  pendInput: { flex: 1, padding: '9px 12px', border: '1px solid var(--border)', borderRadius: 9, fontSize: 13, fontFamily: 'var(--font)', background: '#fff', color: 'var(--dark)' },
  addBtn: { width: 38, border: 'none', borderRadius: 9, background: 'var(--gold)', color: '#fff', fontSize: 20, fontWeight: 700, cursor: 'pointer', lineHeight: 1 },
  pendRow: { display: 'flex', alignItems: 'center', gap: 10, padding: '7px 0', borderBottom: '0.5px solid var(--border)' },
  check: { width: 22, height: 22, borderRadius: 6, border: '1.5px solid var(--gold)', background: '#fff', color: '#fff', cursor: 'pointer', fontSize: 13, fontWeight: 800, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', lineHeight: 1 },
  checkOn: { background: 'var(--gold)' },
  pendDel: { background: 'transparent', border: 'none', color: 'var(--stone)', fontSize: 18, cursor: 'pointer', lineHeight: 1, flexShrink: 0 },
  pendEditIn: { flex: 1, fontSize: 13.5, color: 'var(--dark)', fontFamily: 'var(--font)', border: '1px solid var(--gold)', borderRadius: 6, padding: '5px 7px', background: '#fff' },
  pendEdit: { background: 'transparent', border: 'none', color: 'var(--stone)', fontSize: 14, cursor: 'pointer', lineHeight: 1, flexShrink: 0 },
  preciosBox: { background: 'var(--cream)', borderRadius: 10, padding: '12px 14px', marginBottom: 14 },
  precioRow: { display: 'flex', alignItems: 'center', gap: 8, padding: '5px 0' },
  precioInput: { width: 90, padding: '7px 10px', border: '1px solid var(--border)', borderRadius: 8, fontSize: 13, fontFamily: 'var(--font)', textAlign: 'right', background: '#fff', color: 'var(--dark)' },
  finTop: { display: 'flex', gap: 12, flexWrap: 'wrap', marginBottom: 12 },
  finBig: { flex: 1, minWidth: 130, background: 'var(--cream)', borderRadius: 12, padding: '14px 16px' },
  finBigNum: { fontSize: 24, fontWeight: 800, color: 'var(--dark)', fontFamily: 'var(--font)', lineHeight: 1.15 },
  finBigLbl: { fontSize: 11, color: 'var(--stone)', marginTop: 4, fontWeight: 600 },
  svcRow: { display: 'flex', alignItems: 'center', gap: 8, padding: '7px 0', borderBottom: '0.5px solid var(--border)' },
  semaforo: { display: 'flex', gap: 14, flexWrap: 'wrap', marginBottom: 10 },
  semItem: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5, color: 'var(--dark)' },
  dot: { width: 11, height: 11, borderRadius: '50%', flexShrink: 0, display: 'inline-block' },
  retPct: { fontSize: 13, color: 'var(--dark)', display: 'flex', alignItems: 'baseline', gap: 6 },
  retRow: { display: 'flex', alignItems: 'center', gap: 9, padding: '6px 0', borderBottom: '0.5px solid var(--border)' },
  barTrack: { height: 8, background: 'var(--cream)', borderRadius: 999, overflow: 'hidden' },
  barFill: { height: '100%', background: 'var(--gold)', borderRadius: 999 },
  cumpleAv: { width: 38, height: 38, borderRadius: '50%', background: 'var(--cream)', border: '0.5px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 12.5, fontWeight: 700, color: 'var(--stone)', flexShrink: 0 },
  cumpleAvHoy: { background: 'var(--gold)', color: '#fff', borderColor: 'var(--gold)' },
  cumpleHoyBox: { background: 'rgba(205,167,136,0.12)', border: '1px solid var(--gold)', borderRadius: 12, padding: '10px 12px', marginBottom: 12 },
  cumpleBadge: { display: 'inline-block', fontSize: 10, fontWeight: 800, color: '#fff', background: 'var(--gold)', borderRadius: 20, padding: '3px 10px' },
};
