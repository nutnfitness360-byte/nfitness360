import React, { useState, useEffect, useRef } from 'react';
import { db } from '../firebase/config';
import { collection, query, where, onSnapshot, doc, updateDoc, getDoc, setDoc } from 'firebase/firestore';
import { useAuth } from '../context/AuthContext';
import { useBranding, aplicarColores } from '../context/BrandingContext';
import Topbar from '../components/Topbar';
import PerfilPaciente from '../components/PerfilPaciente';
import Agenda from '../components/Agenda';
import ContadorEquivalencias from '../components/ContadorEquivalencias';
import Somatocarta from '../components/Somatocarta';
import { puede, creditoAretia } from '../utils/plan';
import { apegoPorPeriodo } from '../utils/apego';
import { buildRecomendacionesHTML } from '../report/recomendacionesHTML';
import { cargarPerfilPdf } from '../utils/multiTenant';
import { renderRich } from '../utils/richText';
import { parseDriveLink } from '../utils/drive';
import { resumenSaldo, venceDeLote, familiaLabel, nuevoLote, PAQUETES_DEFAULT } from '../utils/creditos';
import { REGIMENES_FISCALES, USOS_CFDI, CFDI_DEFAULT } from '../data/catalogosCFDI';

// Red de seguridad: si algo dentro truena, muestra el error en vez de dejar la pantalla
// en blanco (un error sin capturar en React desmonta toda la app = pantalla blanca).
class RutinaBoundary extends React.Component {
  constructor(props) { super(props); this.state = { err: null, stack: '' }; }
  static getDerivedStateFromError(err) { return { err }; }
  componentDidCatch(err, info) {
    try { console.error('Rutina crash:', err, info); } catch (e) {}
    // El "component stack" nombra el componente exacto que falló (para diagnosticar).
    var st = (info && info.componentStack) ? String(info.componentStack).trim().split('\n').slice(0, 14).join('\n') : '';
    this.setState({ stack: st });
  }
  render() {
    if (this.state.err) {
      const msg = (this.state.err && this.state.err.message) ? this.state.err.message : String(this.state.err);
      return (
        <div className="card">
          <div style={{ fontSize: 13, color: 'var(--dark)', lineHeight: 1.5 }}>
            No se pudo mostrar esta sección. Toma una captura de TODO este recuadro y compártela con tu nutrióloga:
            <div style={{ marginTop: 8, fontSize: 12, color: 'var(--danger)', fontFamily: 'monospace', wordBreak: 'break-word' }}>{msg}</div>
            {this.state.stack ? <pre style={{ marginTop: 8, fontSize: 10.5, color: 'var(--stone)', fontFamily: 'monospace', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{this.state.stack}</pre> : null}
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

// Boundary chico: si lo de adentro truena, no rompe la página — simplemente no lo muestra.
class SafeBlock extends React.Component {
  constructor(props) { super(props); this.state = { err: false }; }
  static getDerivedStateFromError() { return { err: true }; }
  componentDidCatch(e) { try { console.error('SafeBlock:', e); } catch (x) {} }
  render() { return this.state.err ? null : this.props.children; }
}

/* Animación de un ejercicio: alterna sus 2 fotos (1.8 s por imagen, fundido 0.5 s). */
function AnimEj({ imgs, size, fill }) {
  const [f, setF] = useState(0);
  useEffect(() => {
    if (!imgs || imgs.length < 2) return undefined;
    const t = setInterval(() => setF(x => (x ? 0 : 1)), 1800);
    return () => clearInterval(t);
  }, [imgs]);
  const a = imgs && imgs[0];
  const b = imgs && (imgs[1] || imgs[0]);
  const box = fill ? { width: '100%', aspectRatio: '1 / 1' } : { width: size || 52, height: size || 52 };
  return (
    <div style={{ position: 'relative', ...box, borderRadius: fill ? 14 : 9, overflow: 'hidden', background: '#f3ece3', flexShrink: 0 }}>
      {b && <img src={b} alt="" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover' }} />}
      {a && <img src={a} alt="" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover', opacity: f ? 0 : 1, transition: 'opacity 0.5s ease-in-out' }} />}
    </div>
  );
}

// Módulo de facturación (CFDI) en modo prueba: se OCULTA por completo salvo que la
// instancia lo habilite con REACT_APP_FACTURACION=true. Así los clientes no lo ven.
const FACTURACION_ON = puede('cfdi');
// Rutina de entrenamiento: oculta salvo que la instancia la habilite con REACT_APP_RUTINA_IA=true.
const RUTINA_ON = String(process.env.REACT_APP_RUTINA_IA || '').toLowerCase() === 'true';
// Biblioteca de suplementos con imagen (solo instancias que la activan, ej. Majo Luna).
const SUPLE_BIBLIOTECA = String(process.env.REACT_APP_SUPLE_BIBLIOTECA || '').toLowerCase() === 'true';
const COBROS_ON = puede('cobros');
const DEPORTIVO_ON = puede('deportivo');
const _esUrlSup = (s) => /^https?:\/\//i.test((s || '').toString().trim());

/* ===== mini gráfica de línea (SVG, idéntica a la del expediente) ===== */
const METODO_LABEL = { efectivo: 'Efectivo', tarjeta: 'Tarjeta', transferencia: 'Transferencia', stripe: 'En línea', consultorio: 'Consultorio', reagendado: 'Reagendada' };
const MESES_MINI = ['ene','feb','mar','abr','may','jun','jul','ago','sep','oct','nov','dic'];
const fmtMesP = (f) => { const d = new Date(f + 'T00:00:00'); return isNaN(d) ? f : `${d.getDate()} ${MESES_MINI[d.getMonth()]}`; };
const fmtSello = (ts) => { const d = new Date(ts); return isNaN(d) ? '' : d.toLocaleString('es-MX', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' }); };
function Linea({ data, field, color, unit }) {
  const valid = (data || []).filter(d => typeof d[field] === 'number' && !isNaN(d[field]));
  if (valid.length === 0) return <div style={{ fontSize: 12, color: 'var(--stone)', padding: '20px 0', textAlign: 'center' }}>Sin mediciones aún</div>;
  const w = 300, h = 120, pad = 26;
  const vals = valid.map(d => d[field]);
  const min = Math.min(...vals), max = Math.max(...vals), span = (max - min) || 1;
  const n = valid.length;
  const X = (i) => n === 1 ? w / 2 : pad + (i * (w - 2 * pad)) / (n - 1);
  const Y = (v) => h - pad - ((v - min) / span) * (h - 2 * pad);
  const pts = valid.map((d, i) => `${X(i)},${Y(d[field])}`).join(' ');
  return (
    <svg viewBox={`0 0 ${w} ${h}`} style={{ width: '100%', height: 'auto', display: 'block', fontFamily: 'var(--font)' }}>
      <line x1={pad} y1={h - pad} x2={w - pad} y2={h - pad} stroke="var(--border)" strokeWidth="1" />
      {valid.length > 1 && <polyline points={pts} fill="none" stroke={color} strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" />}
      {valid.map((d, i) => <circle key={i} cx={X(i)} cy={Y(d[field])} r="3.5" fill={color} />)}
      {valid.map((d, i) => (
        <text key={'x' + i} x={X(i)} y={h - pad + 14} fontSize="8.5" fill="var(--stone)" textAnchor="middle">{fmtMesP(d.fecha)}</text>
      ))}
      <text x={pad - 4} y={Y(max) + 3} fontSize="9" fill="var(--stone)" textAnchor="end">{max}{unit}</text>
      {min !== max && <text x={pad - 4} y={Y(min) + 3} fontSize="9" fill="var(--stone)" textAnchor="end">{min}{unit}</text>}
    </svg>
  );
}

/* ===== pliegues (mm) y perímetros (cm) — mismas etiquetas que el panel de la nutrióloga ===== */
const PLIEGUES_P = [
  { k: 'triceps', l: 'Tríceps' },
  { k: 'subescapular', l: 'Subescapular' },
  { k: 'supraespinal', l: 'Supraespinal / suprailiaco' },
  { k: 'abdominal', l: 'Abdominal' },
  { k: 'muslo', l: 'Muslo' },
  { k: 'pantorrilla', l: 'Pantorrilla' },
];
const PERIMETROS_P = [
  { k: 'brazoRelajado', l: 'Brazo relajado' },
  { k: 'brazoFuerza', l: 'Brazo con fuerza' },
  { k: 'cintura', l: 'Cintura' },
  { k: 'abdomen', l: 'Abdomen' },
  { k: 'cadera', l: 'Cadera' },
];
const ANTRO_COLORS_P = ['var(--gold)', 'var(--stone)', 'var(--sage)', 'var(--danger)', '#5B7C99', '#3E6B5B'];

const D = {
  section: { fontSize: 18, fontWeight: 700, color: 'var(--dark)', margin: '20px 4px 10px' },
  grid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 12 },
  gridAcc: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 12 },
  tile: { background: '#fff', border: '0.5px solid var(--border)', borderRadius: 14, padding: '14px 14px 10px' },
  tileTitle: { fontSize: 15, fontWeight: 700, color: 'var(--dark)' },
  tileValue: { fontSize: 26, fontWeight: 800, color: 'var(--dark)', margin: '0 0 6px', lineHeight: 1.1 },
  tileUnit: { fontSize: 12, fontWeight: 600, color: 'var(--stone)' },
  access: { background: '#fff', border: '0.5px solid var(--border)', borderRadius: 14, padding: '18px 16px', cursor: 'pointer', textAlign: 'left', fontFamily: 'var(--font)', display: 'flex', flexDirection: 'column', gap: 10, alignItems: 'flex-start' },
  accessLabel: { fontSize: 15, fontWeight: 700, color: 'var(--dark)' },
  accessSub: { fontSize: 11, color: 'var(--stone)' },
};

const IconAgendar = <svg viewBox="0 0 24 24" width="30" height="30" strokeWidth="1.5" fill="none" stroke="var(--gold)"><path strokeLinecap="round" strokeLinejoin="round" d="M6.75 3v2.25M17.25 3v2.25M3 18.75V7.5a2.25 2.25 0 012.25-2.25h13.5A2.25 2.25 0 0121 7.5v11.25m-18 0A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75m-18 0v-7.5A2.25 2.25 0 015.25 9h13.5A2.25 2.25 0 0121 11.25v7.5" /></svg>;
const IconPlan = <svg viewBox="0 0 24 24" width="30" height="30" strokeWidth="1.5" fill="none" stroke="var(--gold)"><path strokeLinecap="round" strokeLinejoin="round" d="M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0 0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25m2.25 0H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 00-9-9z" /></svg>;
const IconRecom = <svg viewBox="0 0 24 24" width="30" height="30" strokeWidth="1.5" fill="none" stroke="var(--gold)"><path strokeLinecap="round" strokeLinejoin="round" d="M12 18v-5.25m0 0a6.01 6.01 0 001.5-.189m-1.5.189a6.01 6.01 0 01-1.5-.189m3.75 7.478a12.06 12.06 0 01-4.5 0m3.75 2.383a14.406 14.406 0 01-3 0M14.25 18v-.192c0-.983.658-1.823 1.508-2.316a7.5 7.5 0 10-7.517 0c.85.493 1.509 1.333 1.509 2.316V18" /></svg>;

const APARIENCIA_TOKENS = [
  { k: 'cream', l: 'Fondo' },
  { k: 'card', l: 'Tarjetas' },
  { k: 'gold', l: 'Acento (botones)' },
  { k: 'dark', l: 'Texto' },
];

// Preferencia personal de colores del paciente: solo afecta SU vista (capa por encima de la marca).
function AparienciaPaciente({ expediente, brandColors }) {
  const [val, setVal] = useState({ ...brandColors, ...((expediente && expediente.coloresPersonales) || {}) });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');

  useEffect(() => {
    setVal({ ...brandColors, ...((expediente && expediente.coloresPersonales) || {}) });
  }, [brandColors, expediente]);

  const setColor = (k, v) => {
    const next = { ...val, [k]: v };
    setVal(next);
    aplicarColores({ ...brandColors, ...next }); // vista previa en vivo
  };

  const guardar = async () => {
    if (!expediente) { setMsg('Tu cuenta aún no está vinculada a un expediente.'); return; }
    const personal = {};
    APARIENCIA_TOKENS.forEach(({ k }) => { if (val[k]) personal[k] = val[k]; });
    setBusy(true); setMsg('');
    try {
      await updateDoc(doc(db, 'pacientes', expediente.id), { coloresPersonales: personal });
      setMsg('Colores guardados ✓');
    } catch (e) { setMsg('No se pudo guardar: ' + e.message); }
    setBusy(false);
  };

  const restablecer = async () => {
    setVal({ ...brandColors });
    aplicarColores(brandColors);
    setMsg('');
    if (!expediente) return;
    setBusy(true);
    try {
      await updateDoc(doc(db, 'pacientes', expediente.id), { coloresPersonales: {} });
      setMsg('Se restablecieron los colores de la marca.');
    } catch (e) { setMsg('No se pudo restablecer: ' + e.message); }
    setBusy(false);
  };

  return (
    <div style={{ background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 16, padding: '20px 22px', marginTop: 18 }}>
      <div style={{ fontSize: 16, fontWeight: 700, color: 'var(--dark)', marginBottom: 4 }}>Apariencia</div>
      <div style={{ fontSize: 12.5, color: 'var(--stone)', lineHeight: 1.5, marginBottom: 16 }}>Personaliza los colores de tu vista. Solo afectan cómo tú ves la app; no cambian la marca de tu nutriólogo(a).</div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 11, maxWidth: 360 }}>
        {APARIENCIA_TOKENS.map(({ k, l }) => (
          <label key={k} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, fontSize: 13.5, color: 'var(--stone)' }}>
            {l}
            <input type="color" value={val[k] || '#000000'} onChange={e => setColor(k, e.target.value)}
              style={{ width: 46, height: 30, border: 'none', background: 'none', cursor: 'pointer', padding: 0 }} />
          </label>
        ))}
      </div>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginTop: 18 }}>
        <button onClick={guardar} disabled={busy}
          style={{ background: 'var(--gold)', color: '#fff', border: 'none', borderRadius: 9, padding: '9px 18px', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>
          {busy ? 'Guardando…' : 'Guardar mis colores'}
        </button>
        <button onClick={restablecer} disabled={busy}
          style={{ background: 'transparent', color: 'var(--stone)', border: '1px solid var(--border)', borderRadius: 9, padding: '9px 16px', fontSize: 13, cursor: 'pointer' }}>
          Volver a los colores de la marca
        </button>
        {msg ? <span style={{ fontSize: 12.5, color: 'var(--stone)' }}>{msg}</span> : null}
      </div>
    </div>
  );
}

// Método de pago de la cita/lote → clave Forma de Pago del SAT (c_FormaPago).
const METODO_A_FORMA = { efectivo: '01', transferencia: '03', tarjeta: '04', stripe: '04', consultorio: '01', reagendado: '99' };
function metodoAFormaPago(m) { return METODO_A_FORMA[m] || '99'; }
const FAC_INP = { border: '0.5px solid var(--border)', borderRadius: 8, padding: '9px 10px', fontSize: 13, fontFamily: 'var(--font)', color: 'var(--dark)', background: '#fff', width: '100%', boxSizing: 'border-box' };
const FAC_LBL = { fontSize: 9.5, color: 'var(--stone)', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.3px', marginBottom: 4, display: 'block' };
const fMoney = (n) => '$' + Number(n || 0).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// Normaliza el doc datosFiscales a un arreglo de perfiles (migra el formato viejo de 1 solo).
function leerPerfiles(d) {
  if (!d) return [];
  if (Array.isArray(d.perfiles)) return d.perfiles;
  if (d.rfc) return [{ id: 'p0', rfc: d.rfc, razonSocial: d.razonSocial || '', regimen: d.regimen || '', usoCFDI: d.usoCFDI || 'G03', cp: d.cp || '', correoFactura: d.correoFactura || '' }];
  return [];
}

// Formulario para agregar / editar un perfil de facturación.
function PerfilForm({ correo, perfil, onListo, onCancelar }) {
  const [f, setF] = useState({ id: '', rfc: '', razonSocial: '', regimen: '', usoCFDI: 'G03', cp: '', correoFactura: '', ...(perfil || {}) });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const set = (k, v) => setF(prev => ({ ...prev, [k]: v }));
  const guardar = async () => {
    if (!(f.rfc || '').trim() || !(f.razonSocial || '').trim() || !f.regimen || !(f.cp || '').trim()) {
      setMsg('Completa RFC, nombre/razón social, régimen y código postal.'); return;
    }
    setBusy(true); setMsg('');
    try {
      const snap = await getDoc(doc(db, 'datosFiscales', correo));
      const perfiles = leerPerfiles(snap.exists() ? snap.data() : null).slice();
      const nuevo = {
        id: f.id || ('p' + Date.now()),
        rfc: (f.rfc || '').trim().toUpperCase(), razonSocial: (f.razonSocial || '').trim(),
        regimen: f.regimen, usoCFDI: f.usoCFDI || 'G03', cp: (f.cp || '').trim(),
        correoFactura: (f.correoFactura || '').trim().toLowerCase(),
      };
      const i = perfiles.findIndex(p => p.id === nuevo.id);
      if (i >= 0) perfiles[i] = nuevo; else perfiles.push(nuevo);
      await setDoc(doc(db, 'datosFiscales', correo), { correo, perfiles }, { merge: true });
      if (onListo) onListo(nuevo.id);
    } catch (e) { setMsg('No se pudo guardar: ' + e.message); setBusy(false); }
  };
  return (
    <div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 10 }}>
        <label><span style={FAC_LBL}>RFC</span><input style={FAC_INP} value={f.rfc} onChange={e => set('rfc', e.target.value.toUpperCase())} placeholder="XAXX010101000" /></label>
        <label><span style={FAC_LBL}>Código postal (fiscal)</span><input style={FAC_INP} value={f.cp} onChange={e => set('cp', e.target.value.replace(/[^0-9]/g, '').slice(0, 5))} placeholder="00000" inputMode="numeric" /></label>
        <label style={{ gridColumn: '1 / -1' }}><span style={FAC_LBL}>Razón social / Nombre (como en el SAT)</span><input style={FAC_INP} value={f.razonSocial} onChange={e => set('razonSocial', e.target.value)} placeholder="Nombre o razón social, sin régimen societario" /></label>
        <label><span style={FAC_LBL}>Régimen fiscal</span>
          <select style={FAC_INP} value={f.regimen} onChange={e => set('regimen', e.target.value)}>
            <option value="">Selecciona…</option>
            {REGIMENES_FISCALES.map(r => <option key={r.clave} value={r.clave}>{r.nombre}</option>)}
          </select></label>
        <label><span style={FAC_LBL}>Uso del CFDI</span>
          <select style={FAC_INP} value={f.usoCFDI} onChange={e => set('usoCFDI', e.target.value)}>
            {USOS_CFDI.map(u => <option key={u.clave} value={u.clave}>{u.nombre}</option>)}
          </select></label>
        <label style={{ gridColumn: '1 / -1' }}><span style={FAC_LBL}>Correo para la factura (opcional)</span><input style={FAC_INP} value={f.correoFactura} onChange={e => set('correoFactura', e.target.value)} placeholder={correo || 'correo@ejemplo.com'} /></label>
      </div>
      <div style={{ display: 'flex', gap: 10, marginTop: 14 }}>
        <button onClick={guardar} disabled={busy} style={{ background: 'var(--gold)', color: '#fff', border: 'none', borderRadius: 9, padding: '10px 18px', fontWeight: 700, fontSize: 13, cursor: 'pointer', fontFamily: 'var(--font)' }}>{busy ? 'Guardando…' : 'Guardar perfil'}</button>
        <button onClick={onCancelar} disabled={busy} style={{ background: '#fff', color: 'var(--dark)', border: '1px solid var(--border)', borderRadius: 9, padding: '10px 18px', fontWeight: 600, fontSize: 13, cursor: 'pointer', fontFamily: 'var(--font)' }}>Cancelar</button>
      </div>
      {msg && <div style={{ fontSize: 12.5, color: 'var(--stone)', marginTop: 10 }}>{msg}</div>}
    </div>
  );
}

// Vista completa de Facturación en el portal del paciente.
function FacturacionView({ email, citas, creditos }) {
  const correo = (email || '').toLowerCase();
  const [cfg, setCfg] = useState(CFDI_DEFAULT);
  const [perfiles, setPerfiles] = useState([]);
  const [facturas, setFacturas] = useState([]);
  const [perfilSel, setPerfilSel] = useState('');
  const [editando, setEditando] = useState(null);   // objeto perfil (editar), {} (nuevo) o null
  const [busyKey, setBusyKey] = useState('');        // key del renglón que se está facturando
  const [msg, setMsg] = useState('');
  const [ultima, setUltima] = useState(null);        // { uuid, pdfBase64 }

  useEffect(() => onSnapshot(doc(db, 'config', 'dashboard'), snap => {
    setCfg({ ...CFDI_DEFAULT, ...(((snap && snap.data()) || {}).cfdi || {}) });
  }, () => {}), []);
  useEffect(() => {
    if (!correo) return undefined;
    return onSnapshot(doc(db, 'datosFiscales', correo), snap => {
      const ps = leerPerfiles(snap.exists() ? snap.data() : null);
      setPerfiles(ps);
      setPerfilSel(prev => (prev && ps.some(p => p.id === prev)) ? prev : ((ps[0] && ps[0].id) || ''));
    }, () => {});
  }, [correo]);
  useEffect(() => {
    if (!correo) return undefined;
    const qF = query(collection(db, 'facturas'), where('correo', '==', correo));
    return onSnapshot(qF, snap => setFacturas(snap.docs.map(d => d.data())), () => {});
  }, [correo]);

  const activo = !!cfg.activo;

  // Conceptos facturables: consultas pagadas (no de paquete) + paquetes comprados; sin factura previa.
  const facturables = [];
  (citas || []).forEach(c => {
    if (c.estadoPago === 'pagado' && !c.loteId && !c.facturaUUID) {
      const importe = Number(c.monto) || Number(cfg.precioConsulta) || 0;
      if (importe > 0) facturables.push({ key: 'cita:' + c.id, tipo: 'cita', id: c.id, fecha: c.fecha || '', desc: (c.tipoNombre || 'Consulta de nutrición'), importe, formaPago: metodoAFormaPago(c.metodoPago) });
    }
  });
  (((creditos && creditos.lotes) || [])).forEach(l => {
    if (Number(l.monto) > 0 && !l.facturaUUID) {
      facturables.push({ key: 'lote:' + l.id, tipo: 'lote', id: l.id, fecha: (l.fecha || '').slice(0, 10), desc: (l.paqueteNombre || 'Paquete de consultas'), importe: Number(l.monto), formaPago: l.origen === 'stripe' ? '04' : '01' });
    }
  });
  facturables.sort((a, b) => String(b.fecha).localeCompare(String(a.fecha)));
  const descargar = (uuid, pdf) => {
    if (!pdf) return;
    try { const a = document.createElement('a'); a.href = 'data:application/pdf;base64,' + pdf; a.download = 'Factura_' + uuid + '.pdf'; document.body.appendChild(a); a.click(); document.body.removeChild(a); } catch (e) { /* noop */ }
  };
  const marcarFacturados = async (items, uuid) => {
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (it.tipo === 'cita') { try { await updateDoc(doc(db, 'citas', it.id), { facturaUUID: uuid }); } catch (e) { /* noop */ } }
    }
    const ids = items.filter(x => x.tipo === 'lote').map(x => x.id);
    if (ids.length) {
      try {
        const snap = await getDoc(doc(db, 'creditosConsultas', correo));
        const data = snap.exists() ? snap.data() : { lotes: [], usos: [] };
        const setIds = {}; ids.forEach(id => { setIds[id] = true; });
        const lotes = (data.lotes || []).map(l => setIds[l.id] ? { ...l, facturaUUID: uuid } : l);
        await setDoc(doc(db, 'creditosConsultas', correo), { correo, lotes, usos: data.usos || [] }, { merge: true });
      } catch (e) { /* noop */ }
    }
  };
  // Factura UN concepto (una factura por consulta/paquete, por separado).
  const facturarItem = async (item) => {
    if (!activo) return;
    if (!perfilSel) { setMsg('Selecciona (o agrega) un perfil de facturación.'); return; }
    if (!cfg.emisorNombre || !cfg.lugarExpedicion || !cfg.regimenEmisor) { setMsg('La facturación aún no está configurada por completo. Avísale a tu nutrióloga.'); return; }
    const perfil = perfiles.find(p => p.id === perfilSel);
    if (!perfil) { setMsg('Selecciona un perfil válido.'); return; }
    const url = process.env.REACT_APP_APPSCRIPT_URL;
    if (!url) { setMsg('No se pudo conectar con el servicio de facturación.'); return; }
    const rate = cfg.iva === '16' ? 0.16 : cfg.iva === '8' ? 0.08 : 0;
    const conceptos = [{
      cantidad: 1,
      valorUnitario: rate > 0 ? Math.round((item.importe / (1 + rate)) * 100) / 100 : item.importe,
      descripcion: (cfg.descripcion || 'Consulta de nutrición') + (item.fecha ? ' — ' + item.fecha : ''),
      claveProdServ: cfg.claveProdServ || '85151600', claveUnidad: cfg.claveUnidad || 'E48', unidad: 'Servicio', ivaCode: cfg.iva || 'exento',
    }];
    setBusyKey(item.key); setMsg(''); setUltima(null);
    try {
      const payload = {
        action: 'facturarCFDI', ambiente: cfg.produccion ? 'produccion' : 'sandbox',
        emisor: { nombre: cfg.emisorNombre, regimenFiscal: cfg.regimenEmisor, lugarExpedicion: cfg.lugarExpedicion },
        receptor: { rfc: (perfil.rfc || '').toUpperCase(), nombre: perfil.razonSocial, cp: perfil.cp, regimenFiscal: perfil.regimen, usoCFDI: perfil.usoCFDI || 'G03', correo: perfil.correoFactura || correo },
        conceptos, retencion: { aplica: !!cfg.retencionAplica, isrPct: cfg.retIsr, ivaPct: cfg.retIva },
        formaPago: item.formaPago || '99', metodoPago: 'PUE', referencia: 'NF' + Date.now(), correoFactura: perfil.correoFactura || correo,
      };
      const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(payload), redirect: 'follow' });
      let d; try { d = JSON.parse(await res.text()); } catch (_) { d = null; }
      if (d && d.ok && d.uuid) {
        await marcarFacturados([item], d.uuid);
        try { await setDoc(doc(db, 'facturas', d.uuid), { uuid: d.uuid, correo, fecha: new Date().toISOString(), total: item.importe, rfc: (perfil.rfc || '').toUpperCase(), conceptos: [{ desc: item.desc, fecha: item.fecha, importe: item.importe }] }); } catch (e) { /* noop */ }
        setUltima({ uuid: d.uuid, pdfBase64: d.pdfBase64 || '' });
        setMsg('¡Factura generada! Folio fiscal (UUID): ' + d.uuid + (d.pdfBase64 ? '' : ' — te la enviamos por correo.'));
      } else {
        setMsg('No se pudo generar la factura: ' + ((d && d.error) || 'error desconocido') + '.');
      }
    } catch (e) { setMsg('No se pudo procesar: ' + e.message); }
    setBusyKey('');
  };

  return (
    <>
      <h1 style={{ fontSize: 28, fontWeight: 800, color: 'var(--dark)', margin: '4px 4px 16px', fontFamily: 'var(--font)' }}>Facturación</h1>

      {!activo && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, background: '#FBF4EF', border: '1px solid var(--border)', borderRadius: 10, padding: '11px 14px', marginBottom: 14, fontSize: 12.5, color: 'var(--stone)' }}>
          <span aria-hidden style={{ fontSize: 15 }}>🕓</span>
          <span>La <b>facturación en línea estará disponible muy pronto</b>. Por ahora puedes guardar tus datos fiscales; el botón para facturar se activará en cuanto esté listo.</span>
        </div>
      )}

      <div className="card">
        <div className="card-title">Perfil de facturación</div>
        {editando ? (
          <>
            <div style={{ fontSize: 12.5, color: 'var(--stone)', marginBottom: 12, lineHeight: 1.5 }}>Tus datos deben coincidir EXACTO con tu Constancia de Situación Fiscal del SAT.</div>
            <PerfilForm correo={correo} perfil={editando.id ? editando : null} onCancelar={() => setEditando(null)} onListo={(id) => { setEditando(null); if (id) setPerfilSel(id); }} />
          </>
        ) : (
          <>
            {perfiles.length === 0 ? (
              <div style={{ fontSize: 12.5, color: 'var(--stone)', marginBottom: 12, lineHeight: 1.5 }}>Aún no tienes un perfil de facturación. Agrega uno para poder generar tus facturas.</div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 12 }}>
                {perfiles.map(p => (
                  <div key={p.id} style={{ display: 'flex', alignItems: 'center', gap: 10, border: '1px solid var(--border)', borderRadius: 10, padding: '10px 12px', background: perfilSel === p.id ? '#F4F8F6' : '#fff' }}>
                    <input type="radio" name="perfilSel" checked={perfilSel === p.id} onChange={() => setPerfilSel(p.id)} title="Usar este perfil para facturar" />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontWeight: 700, fontSize: 13.5, color: 'var(--dark)' }}>{p.razonSocial || '(sin nombre)'}</div>
                      <div style={{ fontSize: 12, color: 'var(--stone)' }}>{p.rfc}{p.cp ? ' · CP ' + p.cp : ''}</div>
                    </div>
                    <button onClick={() => setEditando(p)} style={{ background: '#fff', color: 'var(--dark)', border: '1px solid var(--border)', borderRadius: 8, padding: '7px 12px', fontWeight: 600, fontSize: 12.5, cursor: 'pointer', fontFamily: 'var(--font)' }}>Editar datos</button>
                  </div>
                ))}
              </div>
            )}
            <button onClick={() => setEditando({})} style={{ background: perfiles.length ? '#fff' : 'var(--gold)', color: perfiles.length ? 'var(--dark)' : '#fff', border: perfiles.length ? '1px solid var(--border)' : 'none', borderRadius: 9, padding: '10px 16px', fontWeight: 700, fontSize: 13, cursor: 'pointer', fontFamily: 'var(--font)' }}>+ Agregar perfil de facturación</button>
          </>
        )}
      </div>

      <div className="card">
        <div className="card-title">Pendientes por facturar</div>
        {facturables.length === 0 ? (
          <div style={{ fontSize: 12.5, color: 'var(--stone)', lineHeight: 1.5 }}>No tienes consultas o paquetes pagados pendientes de facturar. Cuando pagues una consulta (o la nutrióloga la marque como pagada), aparecerá aquí.</div>
        ) : (
          <>
            <div style={{ fontSize: 12.5, color: 'var(--stone)', marginBottom: 10, lineHeight: 1.5 }}>Cada consulta o paquete se factura <b>por separado</b>. Presiona <b>Facturar</b> en el que quieras.</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
              {facturables.map(x => (
                <div key={x.key} style={{ display: 'flex', alignItems: 'center', gap: 10, border: '1px solid var(--border)', borderRadius: 10, padding: '10px 12px', background: '#fff' }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 700, fontSize: 13.5, color: 'var(--dark)' }}>{x.desc}</div>
                    <div style={{ fontSize: 12, color: 'var(--stone)' }}>{x.tipo === 'lote' ? 'Paquete' : 'Consulta'}{x.fecha ? ' · ' + x.fecha : ''}</div>
                  </div>
                  <div style={{ fontWeight: 800, fontSize: 14, color: 'var(--dark)', marginRight: 4 }}>{fMoney(x.importe)}</div>
                  <button onClick={() => facturarItem(x)} disabled={!!busyKey || !activo}
                    title={activo ? 'Generar la factura de este concepto' : 'La facturación aún no está disponible'}
                    style={{ background: activo ? 'var(--gold)' : 'var(--border)', color: activo ? '#fff' : 'var(--stone)', border: 'none', borderRadius: 8, padding: '8px 14px', fontWeight: 700, fontSize: 12.5, cursor: (busyKey || !activo) ? 'not-allowed' : 'pointer', fontFamily: 'var(--font)', opacity: (busyKey || !activo) ? 0.75 : 1, whiteSpace: 'nowrap' }}>
                    {busyKey === x.key ? 'Procesando…' : 'Facturar'}
                  </button>
                </div>
              ))}
            </div>
          </>
        )}
        {ultima && ultima.pdfBase64 && (
          <button onClick={() => descargar(ultima.uuid, ultima.pdfBase64)} style={{ marginTop: 12, background: 'var(--sage)', color: '#fff', border: 'none', borderRadius: 9, padding: '9px 16px', fontWeight: 700, fontSize: 13, cursor: 'pointer', fontFamily: 'var(--font)' }}>Descargar PDF de tu factura</button>
        )}
        {msg && <div style={{ fontSize: 12.5, color: 'var(--stone)', marginTop: 10, lineHeight: 1.5 }}>{msg}</div>}
      </div>

      {facturas.length > 0 && (
        <div className="card">
          <div className="card-title">Facturas generadas</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
            {facturas.slice().sort((a, b) => String(b.fecha).localeCompare(String(a.fecha))).map(fa => (
              <div key={fa.uuid} style={{ display: 'flex', alignItems: 'center', gap: 10, border: '1px solid var(--border)', borderRadius: 10, padding: '10px 12px' }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 700, fontSize: 12.5, color: 'var(--dark)', wordBreak: 'break-all' }}>{fa.uuid}</div>
                  <div style={{ fontSize: 12, color: 'var(--stone)' }}>{String(fa.fecha || '').slice(0, 10)} · {fMoney(fa.total)}</div>
                </div>
              </div>
            ))}
          </div>
          <div style={{ fontSize: 11.5, color: 'var(--stone)', marginTop: 10, lineHeight: 1.5 }}>Tu factura (XML y PDF) también llega a tu correo al generarse.</div>
        </div>
      )}
    </>
  );
}
/* ===== Registro de gimnasio: utilidades + tarjetas por sesión ===== */
const MESES_REG = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const DIAS_REG = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
function fmtFechaReg(f) {
  const d = new Date(String(f) + 'T00:00:00');
  if (isNaN(d.getTime())) return String(f || '');
  return DIAS_REG[d.getDay()] + ' ' + d.getDate() + ' ' + MESES_REG[d.getMonth()];
}
function volSesion(ses) {
  return (ses && ses.series ? ses.series : []).reduce((t, s) => {
    const p = parseFloat(s.peso), r = parseFloat(s.reps);
    return t + ((isFinite(p) && isFinite(r)) ? p * r : 0);
  }, 0);
}
// Cuántos renglones de serie pre-cargar a partir del campo "series" del ejercicio.
const nFilasSerie = (v) => {
  const m = String(v == null ? '' : v).match(/\d+/);
  const n = m ? parseInt(m[0], 10) : 1;
  return Math.min(10, Math.max(1, n || 1));
};
const filasVacias = (n) => Array.from({ length: n }, () => ({ peso: '', reps: '' }));

// Tarjetas del registro guardado (una por sesión): tabla de series, volumen y progreso vs. la sesión anterior.
const EQUIPO_LABEL = { barra: 'Barra', mancuerna: 'Mancuerna', maquina: 'Máquina' };
function TarjetasRegistro({ sesiones, titulo }) {
  if (!sesiones || !sesiones.length) return null;
  const hdr = { fontSize: 9, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--stone)', fontWeight: 700 };
  return (
    <div style={{ marginTop: 12 }}>
      {titulo ? <div style={{ fontSize: 10, fontWeight: 800, color: 'var(--stone)', textTransform: 'uppercase', marginBottom: 8 }}>{titulo}</div> : null}
      {sesiones.map((ses, i) => {
        const vol = volSesion(ses);
        const volPrev = i < sesiones.length - 1 ? volSesion(sesiones[i + 1]) : null;
        let badge = null;
        if (volPrev != null && vol > 0 && volPrev > 0) {
          if (vol > volPrev) badge = { t: '▲ Progreso', c: '#2d6b5e', bg: 'rgba(154,185,173,0.22)', bd: 'var(--sage)' };
          else if (vol < volPrev) badge = { t: '▼ Menos', c: 'var(--stone)', bg: '#fff', bd: 'var(--border)' };
          else badge = { t: '= Igual', c: 'var(--stone)', bg: '#fff', bd: 'var(--border)' };
        }
        return (
          <div key={i} style={{ background: '#fff', border: '0.5px solid var(--border)', borderRadius: 12, padding: '11px 12px', marginBottom: 8 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
              <span style={{ fontSize: 13, fontWeight: 800, color: 'var(--dark)', textTransform: 'capitalize' }}>{fmtFechaReg(ses.fecha)}</span>
              {badge && <span style={{ fontSize: 10, fontWeight: 700, color: badge.c, background: badge.bg, border: '1px solid ' + badge.bd, borderRadius: 20, padding: '3px 9px' }}>{badge.t}</span>}
            </div>
            {(ses.equipo || ses.variante) && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
                {ses.equipo && <span style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--dark)', background: 'var(--accent2-soft)', border: '1px solid var(--border)', borderRadius: 20, padding: '3px 9px' }}>🏋️ {EQUIPO_LABEL[ses.equipo] || ses.equipo}</span>}
                {ses.variante && <span style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--dark)', background: 'var(--accent2-soft)', border: '1px solid var(--border)', borderRadius: 20, padding: '3px 9px' }}>🔁 {(ses.variante.nombre || ses.variante)}</span>}
              </div>
            )}
            <div style={{ display: 'grid', gridTemplateColumns: 'auto 1fr 1fr', rowGap: 4, columnGap: 10, fontSize: 12.5 }}>
              <div style={hdr}>Serie</div><div style={hdr}>Peso</div><div style={hdr}>Reps</div>
              {(ses.series || []).map((s, k) => (
                <React.Fragment key={k}>
                  <div style={{ color: 'var(--stone)' }}>{k + 1}</div>
                  <div style={{ fontWeight: 700, color: 'var(--dark)' }}>{s.peso ? s.peso + ' kg' : '–'}</div>
                  <div style={{ fontWeight: 700, color: 'var(--dark)' }}>{s.reps || '–'}</div>
                </React.Fragment>
              ))}
            </div>
            {vol > 0 && (
              <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 8, paddingTop: 7, borderTop: '1px solid var(--border)', fontSize: 11.5, color: 'var(--stone)' }}>
                <span>Volumen total</span><b style={{ color: 'var(--dark)' }}>{vol.toLocaleString('es-MX')} kg</b>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

// iOS (iPhone/iPad) no renderiza la previsualización de Google Drive dentro de un iframe a pantalla
// completa; ahí mostramos una pantalla para abrir el documento en una vista aparte.
const ES_IOS = typeof navigator !== 'undefined' && (/iP(hone|od|ad)/.test(navigator.userAgent || '') || (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1));

export default function PacienteDashboard() {
  const { user } = useAuth();
  // Facturación visible también para la cuenta de pruebas (demos/presentación).
  const correoFacturaPrueba = ['pruebasistnut@gmail.com', 'contacto@aretia.mx'].includes(String((user && user.email) || '').toLowerCase());
  const factOn = FACTURACION_ON || correoFacturaPrueba;
  const { colors } = useBranding();
  const [tab, setTab] = useState('inicio');
  const [rutina, setRutina] = useState(null);     // rutina de entrenamiento aprobada
  const [rutDia, setRutDia] = useState(0);         // día activo en "Mi rutina"
  const [rutEj, setRutEj] = useState(null);        // ejercicio abierto en el modal
  const [rutEjDragY, setRutEjDragY] = useState(0);         // arrastre vertical del modal para cerrarlo
  const rutEjModalRef = useRef(null);                      // nodo del modal (para leer scrollTop)
  const rutEjDragRef = useRef({ startY: 0, dy: 0, canClose: false, dragging: false });
  const [catRut, setCatRut] = useState(null);      // mapa id -> imágenes del catálogo
  const [registros, setRegistros] = useState({});  // porEjercicio: { id: [{fecha, series:[{peso,reps}]}] }
  const [nuevoReg, setNuevoReg] = useState([{ peso: '', reps: '' }]);  // captura de hoy
  const [notas, setNotas] = useState({});          // notas del paciente por ejercicio
  const [notaEdit, setNotaEdit] = useState('');    // borrador de la nota del ejercicio abierto
  const [notaMsg, setNotaMsg] = useState('');      // aviso al guardar la nota
  const [catFull, setCatFull] = useState([]);      // catálogo completo [{id,nombre,musculo,equipo,imgs}]
  const [equipoSel, setEquipoSel] = useState('');  // equipo usado en la sesión (opcional)
  const [varianteSel, setVarianteSel] = useState(null); // ejercicio sustituto (opcional)
  const [varPicker, setVarPicker] = useState(false);    // abrir buscador de variante
  const [varQ, setVarQ] = useState('');            // texto de búsqueda de la variante
  const [citas, setCitas] = useState([]);
  const [expediente, setExpediente] = useState(null);
  const [creditos, setCreditos] = useState({ lotes: [], usos: [] });
  const [paquetesCfg, setPaquetesCfg] = useState(PAQUETES_DEFAULT);
  const [facturacionActiva, setFacturacionActiva] = useState(false);
  const [masOpen, setMasOpen] = useState(false);
  const [compraMsg, setCompraMsg] = useState('');
  const [compraBusy, setCompraBusy] = useState('');
  const [modalCita, setModalCita] = useState(null);
  const [confirmarCancel, setConfirmarCancel] = useState(false);
  const [reagendando, setReagendando] = useState(null);
  const [pagoMsg, setPagoMsg] = useState('');
  const [recoPdfMsg, setRecoPdfMsg] = useState('');
  const [visor, setVisor] = useState(null);   // { url, nombre } del documento abierto dentro de la app
  const [visorMsg, setVisorMsg] = useState('');
  // Abre cualquier archivo del paciente DENTRO de la app (visor con /preview), nunca en Drive.
  const abrirArchivo = (link, nombre) => {
    const p = parseDriveLink(link);
    if (p.kind === 'folder') { setVisorMsg('Ese enlace es de una carpeta, no de un archivo. Pídele a tu nutrióloga el enlace del documento.'); return; }
    if (!p.url) { setVisorMsg('No se pudo abrir el documento. Inténtalo de nuevo o avisa a tu nutrióloga.'); return; }
    setVisor({ url: p.url, nombre: nombre || 'Documento' });
  };
  const [secAbierta, setSecAbierta] = useState({ plan: true, deportivo: false, isak: false, inbody: false, estudios: false });
  const toggleSec = (id) => setSecAbierta(s => ({ ...s, [id]: !s[id] }));
  const [estudioBusy, setEstudioBusy] = useState(false);
  const [estudioMsg, setEstudioMsg] = useState('');
  const estudioInputRef = useRef(null);
  const [uploadBusy, setUploadBusy] = useState('');
  const [uploadMsg, setUploadMsg] = useState({});
  const isakInputRef = useRef(null);
  const inbodyInputRef = useRef(null);

  // Al volver de Stripe: confirma el pago y agenda (o cancela si se abandonó el pago).
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const pago = params.get('pago');
    const compra = params.get('compra');
    if (!pago && !compra) return;
    const citaId = params.get('cita');
    const session = params.get('session');
    const url = process.env.REACT_APP_APPSCRIPT_URL;
    const limpiarUrl = () => window.history.replaceState({}, '', window.location.pathname);
    (async () => {
      try {
        if (compra === 'paquete') {
          const paqueteId = params.get('paquete');
          const correoC = (user?.email || '').toLowerCase();
          if (paqueteId && session && url && correoC) {
            const rv = await fetch(url, {
              method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
              body: JSON.stringify({ action: 'verificarPagoStripe', sessionId: session }), redirect: 'follow',
            });
            let dv; try { dv = JSON.parse(await rv.text()); } catch (_) { dv = null; }
            if (dv && dv.ok && dv.pagado) {
              let pkgs = PAQUETES_DEFAULT;
              try { const cs = await getDoc(doc(db, 'config', 'dashboard')); const cd = cs.exists() ? cs.data() : {}; if (Array.isArray(cd.paquetes) && cd.paquetes.length) pkgs = cd.paquetes; } catch (e) {}
              const pkg = pkgs.find(p => p.id === paqueteId);
              if (pkg) {
                const cc = await getDoc(doc(db, 'creditosConsultas', correoC));
                const cur = cc.exists() ? { lotes: [], usos: [], ...cc.data() } : { lotes: [], usos: [] };
                // Idempotencia: no acreditar dos veces la misma sesión de pago (p. ej. si recarga la página).
                if (!(cur.lotes || []).some(l => l.stripeSession === session)) {
                  const lote = { ...nuevoLote({ familia: pkg.familia, consultas: pkg.consultas, monto: pkg.precio, vigenciaMeses: pkg.vigenciaMeses, origen: 'stripe', paqueteId: pkg.id, paqueteNombre: pkg.nombre }), stripeSession: session };
                  await setDoc(doc(db, 'creditosConsultas', correoC), { correo: correoC, lotes: [...(cur.lotes || []), lote], usos: cur.usos || [] }, { merge: true });
                }
                setPagoMsg('¡Pago confirmado! Se agregaron ' + pkg.consultas + ' consultas a tu saldo. Ya puedes agendarlas.');
              } else {
                setPagoMsg('Tu pago se recibió, pero no encontramos el paquete. Avísale a la nutrióloga para acreditarlo.');
              }
            } else {
              setPagoMsg('Recibimos tu regreso del pago, pero aún no podemos confirmar el cobro. Si el cargo se realizó, tu saldo se reflejará en breve.');
            }
          }
          limpiarUrl();
          return;
        }
        if (compra === 'cancelada') {
          setPagoMsg('La compra del paquete no se completó. Puedes intentarlo de nuevo cuando quieras.');
          limpiarUrl();
          return;
        }
        if (pago === 'ok' && citaId && session && url) {
          const res = await fetch(url, {
            method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
            body: JSON.stringify({ action: 'verificarPagoStripe', sessionId: session }), redirect: 'follow',
          });
          let d; try { d = JSON.parse(await res.text()); } catch (_) { d = null; }
          if (d && d.ok && d.pagado) {
            await updateDoc(doc(db, 'citas', citaId), { estado: 'confirmada', estadoPago: 'pagado' });
            // Ya con el pago confirmado, crea el evento de Calendar + correo de confirmación.
            try {
              const snap = await getDoc(doc(db, 'citas', citaId));
              const c = snap.exists() ? snap.data() : null;
              if (c && !c.eventId) {
                const r2 = await fetch(url, {
                  method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
                  body: JSON.stringify({ action: 'crearCita', marca: (process.env.REACT_APP_MARCA || (typeof window !== 'undefined' && /aretia|sistemanutricio/i.test(window.location.hostname) ? 'aretia' : '')),paciente: c.pacienteNombre, correo: c.pacienteEmail, telefono: c.pacienteTelefono || '', fecha: c.fecha, hora: c.hora, dur: c.dur, tipoNombre: c.tipoNombre, online: c.online, objetivo: c.objetivo, notas: c.notas }), redirect: 'follow',
                });
                let d2; try { d2 = JSON.parse(await r2.text()); } catch (_) { d2 = null; }
                if (d2 && d2.eventId) { try { await updateDoc(doc(db, 'citas', citaId), { eventId: d2.eventId }); } catch (e) {} }
              }
            } catch (e) { /* el evento/correo es secundario; la cita ya quedó pagada */ }
            setPagoMsg('¡Pago confirmado! Tu cita quedó agendada. Te llegará el correo de confirmación.');
          } else {
            setPagoMsg('Recibimos tu regreso de la página de pago, pero todavía no podemos confirmar el cobro. Si el cargo se realizó, tu cita se reflejará en breve; si no, puedes intentar agendar de nuevo.');
          }
        } else if (pago === 'cancelado' && citaId) {
          try { await updateDoc(doc(db, 'citas', citaId), { estado: 'cancelada', estadoPago: 'cancelado' }); } catch (e) {}
          setPagoMsg('El pago no se completó, así que la cita no quedó agendada. Puedes intentarlo de nuevo cuando quieras.');
        }
      } catch (e) {
        setPagoMsg('Ocurrió un detalle al confirmar el pago. Si el cargo se realizó, tu cita se reflejará en breve.');
      }
      limpiarUrl();
    })();
  }, []);

  useEffect(() => {
    const q = query(collection(db, 'citas'), where('pacienteEmail', '==', user.email));
    return onSnapshot(q, snap => setCitas(snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => a.fecha.localeCompare(b.fecha))));
  }, [user]);

  // Saldo de consultas (paquetes) del paciente, por su correo de sesión.
  useEffect(() => {
    const correo = (user?.email || '').toLowerCase();
    if (!correo) return undefined;
    return onSnapshot(doc(db, 'creditosConsultas', correo), snap => {
      setCreditos(snap.exists() ? { lotes: [], usos: [], ...snap.data() } : { lotes: [], usos: [] });
    }, () => setCreditos({ lotes: [], usos: [] }));
  }, [user]);

  // Paquetes disponibles para comprar (desde la configuración).
  useEffect(() => onSnapshot(doc(db, 'config', 'dashboard'), snap => {
    const d = (snap && snap.data()) || {};
    setPaquetesCfg(Array.isArray(d.paquetes) && d.paquetes.length ? d.paquetes : PAQUETES_DEFAULT);
    setFacturacionActiva(!!(d.cfdi && d.cfdi.activo));
  }, () => {}), []);

  // Aplica la preferencia de colores del paciente (capa por encima de la marca) en toda su vista.
  useEffect(() => {
    const personal = (expediente && expediente.coloresPersonales) || null;
    aplicarColores(personal ? { ...colors, ...personal } : colors);
  }, [colors, expediente]);

  // Vincula el expediente del paciente con su cuenta por el correo de sesión.
  useEffect(() => {
    if (!user?.email) return;
    const q = query(collection(db, 'pacientes'), where('correo', '==', user.email.toLowerCase()));
    return onSnapshot(q,
      snap => {
        if (!snap.docs.length) { setExpediente(null); return; }
        // Si por error hubiera más de un expediente con el mismo correo,
        // elegimos de forma determinista el más completo (no uno al azar),
        // para no cruzar datos entre registros.
        const cand = snap.docs.map(d => ({ id: d.id, ...d.data() }));
        const score = e => (e.mediciones || []).length + (e.recomendaciones || []).length +
          (e.planes || []).length + (e.bitacora || []).length + (e.isak || []).length;
        cand.sort((a, b) => score(b) - score(a) || String(a.id).localeCompare(String(b.id)));
        setExpediente(cand[0]);
      },
      () => setExpediente(null));
  }, [user]);

  const hoyKey = new Date().toISOString().slice(0, 10);
  const ahoraMs = Date.now();
  const yaPaso = (c) => { const dt = new Date(c.fecha + 'T' + (c.hora || '23:59') + ':00'); return !isNaN(dt.getTime()) && dt.getTime() < ahoraMs; };
  const proxima = citas.find(c => c.fecha >= hoyKey && c.estado !== 'cancelada' && !yaPaso(c));
  const nombre = user?.displayName?.split(' ')[0] || 'bienvenida';
  const saldoResumen = resumenSaldo(creditos, new Date().toISOString());
  const tieneSaldo = (saldoResumen.normal.lotes.length + saldoResumen.deportiva.lotes.length) > 0;

  const comprarPaquete = async (pkg) => {
    const url = process.env.REACT_APP_APPSCRIPT_URL;
    const correo = (user?.email || '').toLowerCase();
    if (!url || !correo) { setCompraMsg('No se pudo iniciar la compra. Intenta más tarde.'); return; }
    if (!(pkg.precio > 0)) { setCompraMsg('Este paquete no tiene precio configurado.'); return; }
    setCompraBusy(pkg.id); setCompraMsg('');
    try {
      const base = window.location.origin;
      const successUrl = base + '/?compra=paquete&paquete=' + encodeURIComponent(pkg.id) + '&session={CHECKOUT_SESSION_ID}';
      const cancelUrl = base + '/?compra=cancelada';
      const res = await fetch(url, {
        method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ action: 'crearCheckoutStripe', montoCentavos: Math.round(pkg.precio * 100), descripcion: 'Paquete ' + pkg.nombre, correo, citaId: 'pkg_' + pkg.id + '_' + Date.now(), successUrl, cancelUrl }), redirect: 'follow',
      });
      let dp; try { dp = JSON.parse(await res.text()); } catch (_) { dp = null; }
      if (dp && dp.ok && dp.url) { window.location.href = dp.url; return; }
      setCompraMsg('No se pudo iniciar el pago: ' + ((dp && dp.error) || 'intenta de nuevo.'));
    } catch (e) { setCompraMsg('No se pudo iniciar el pago. Intenta de nuevo.'); }
    setCompraBusy('');
  };

  // enviar = true  -> genera el PDF y lo manda al correo del paciente (botón "PDF").
  // enviar = false -> solo genera y lo ABRE dentro de la app, sin mandar correo (botón "Abrir").
  const generarPDFReco = async (reco, enviar = true) => {
    const url = process.env.REACT_APP_APPSCRIPT_URL;
    if (!url) { setRecoPdfMsg('No se pudo generar el PDF (configuración del servidor).'); return; }
    if (!reco || !(reco.texto || reco.estudios || reco.suplementos || reco.ejercicio || reco.hidratacion || reco.generales)) { setRecoPdfMsg('No hay recomendación para generar el PDF.'); return; }
    setRecoPdfMsg(enviar ? 'Enviando el PDF a tu correo…' : 'Abriendo tu PDF…');
    try {
      const nombrePac = expediente?.nombre || user?.displayName || 'Paciente';
      // La tabla de suplementos debe salir de ESTA recomendación (la que llenó la nutrióloga),
      // no de los suplementos globales de la historia clínica; así coincide con el PDF que se envía por correo.
      const perfil = await cargarPerfilPdf(db, expediente && expediente.nutriDueno);
      const html = buildRecomendacionesHTML({ nombre: nombrePac, recomendaciones: [reco], fecha: Date.now(), suplementacion: reco.suplementacionTabla || null, perfil });
      const stamp = (reco.fecha && !isNaN(new Date(reco.fecha).getTime())) ? new Date(reco.fecha).getTime() : Date.now();
      const filename = `Recomendacion_${String(nombrePac).replace(/[^\w-]+/g, '_')}_${stamp}.pdf`;
      const res = await fetch(url, {
        method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        // enviarCorreo=false -> el backend guarda y comparte el PDF, pero NO manda el correo.
        body: JSON.stringify({ action: 'saveRecomendaciones', marca: (process.env.REACT_APP_MARCA || (typeof window !== 'undefined' && /aretia|sistemanutricio/i.test(window.location.hostname) ? 'aretia' : '')),patient: nombrePac, correo: (expediente?.correo || user?.email || '').toLowerCase(), filename, html, enviarCorreo: !!enviar }),
        redirect: 'follow',
      });
      let d; try { d = JSON.parse(await res.text()); } catch (_) { d = { ok: false, error: 'Respuesta no válida del servidor.' }; }
      if (!d.ok || !d.link) throw new Error(d.error || 'No se recibió el enlace del PDF.');
      if (enviar) {
        setRecoPdfMsg('Te enviamos el PDF a tu correo ✓');
      } else {
        setRecoPdfMsg('');
        abrirArchivo(d.link, 'Recomendación');
      }
    } catch (e) {
      setRecoPdfMsg(enviar ? 'No se pudo enviar el PDF. Intenta de nuevo.' : 'No se pudo abrir el PDF. Intenta de nuevo.');
    }
  };

  // Cancelación en servidor (sin confirm; la confirmación es la ventanilla).
  const ejecutarCancelacion = async (c) => {
    if (!c || c.estado === 'cancelada') return;
    try {
      await updateDoc(doc(db, 'citas', c.id), { estado: 'cancelada' });
      const url = process.env.REACT_APP_APPSCRIPT_URL;
      if (url) {
        try {
          await fetch(url, {
            method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
            body: JSON.stringify({
              action: 'cancelarCita', marca: (process.env.REACT_APP_MARCA || (typeof window !== 'undefined' && /aretia|sistemanutricio/i.test(window.location.hostname) ? 'aretia' : '')),
              eventId: c.eventId || '',
              correo: (c.pacienteEmail || user.email || '').toLowerCase(),
              paciente: c.pacienteNombre || nombre,
              fecha: c.fecha,
              hora: c.hora,
              tipoNombre: c.tipoNombre || c.motivo || '',
              online: !!c.online,
              canceladoPor: 'paciente',
            }), redirect: 'follow',
          });
        } catch (e) { /* secundario: ya quedó cancelada */ }
      }
    } catch (e) { alert('No se pudo cancelar: ' + e.message); }
  };

  // ¿Faltan 24 h o más para la cita? (define si puede reagendar)
  const horasFaltantes = (c) => {
    if (!c) return 0;
    const dt = new Date(c.fecha + 'T' + (c.hora || '00:00') + ':00');
    return (dt.getTime() - Date.now()) / 3600000;
  };
  const puedeReagendar = (c) => horasFaltantes(c) >= 24;

  // Botones de la ventanilla
  const pedirConfirmacion = () => setConfirmarCancel(true);
  const confirmarCancelar = async () => { const c = modalCita; setModalCita(null); setConfirmarCancel(false); await ejecutarCancelacion(c); };
  const cerrarModal = () => { setModalCita(null); setConfirmarCancel(false); };
  const iniciarReagendar = () => { const c = modalCita; setModalCita(null); setConfirmarCancel(false); setReagendando(c); setTab('agendar'); };

  const fmtFecha = (key) => {
    if (!key) return '';
    const [y, m, d] = key.split('-');
    return new Date(+y, +m - 1, +d).toLocaleDateString('es-MX', { weekday: 'long', day: 'numeric', month: 'long' }).replace(/^\w/, c => c.toUpperCase());
  };

  // Rutina de entrenamiento: solo se muestra cuando la nutrióloga la aprobó.
  useEffect(() => {
    if (!RUTINA_ON) return undefined;
    if (!expediente || !expediente.id) { setRutina(null); return undefined; }
    return onSnapshot(doc(db, 'rutinas', expediente.id), snap => {
      const d = snap.exists() ? snap.data() : {};
      setRutina((d.estado === 'aprobada' && d.rutina && Array.isArray(d.rutina.dias)) ? d.rutina : null);
    }, () => setRutina(null));
  }, [expediente]);
  // Mi registro de entrenamiento (lo que levanté): un solo doc propio (por id de paciente).
  useEffect(() => {
    if (!RUTINA_ON) return undefined;
    if (!expediente || !expediente.id) { setRegistros({}); setNotas({}); return undefined; }
    return onSnapshot(doc(db, 'registrosRutina', expediente.id), snap => {
      const d = snap.exists() ? snap.data() : {};
      setRegistros(d.porEjercicio || {});
      setNotas(d.notas || {});
    }, () => { setRegistros({}); setNotas({}); });
  }, [expediente]);
  const guardarRegistro = async () => {
    if (!RUTINA_ON || !expediente || !expediente.id || !rutEj) return;
    const limpio = nuevoReg.filter(s => (s.peso || s.reps));
    if (!limpio.length) return;
    const hoy = new Date().toISOString().slice(0, 10);
    const prev = (registros[rutEj.id] || []);
    const extra = {}; if (equipoSel) extra.equipo = equipoSel; if (varianteSel) extra.variante = varianteSel;
    const arr = [{ fecha: hoy, series: limpio, ...extra }, ...prev].slice(0, 30);
    try {
      await setDoc(doc(db, 'registrosRutina', expediente.id), {
        correo: (user.email || '').toLowerCase(),
        pacienteId: expediente.id,
        porEjercicio: { ...registros, [rutEj.id]: arr },
        actualizado: Date.now(),
      }, { merge: true });
      setNuevoReg(filasVacias(nFilasSerie(rutEj.series))); setEquipoSel(''); setVarianteSel(null); setVarPicker(false); setVarQ('');
    } catch (e) { /* silencioso */ }
  };
  // Guardar la nota del ejercicio abierto (se guarda en el mismo doc; la ve la nutrióloga).
  const guardarNota = async () => {
    if (!RUTINA_ON || !expediente || !expediente.id || !rutEj) return;
    const txt = (notaEdit || '').slice(0, 600);
    try {
      await setDoc(doc(db, 'registrosRutina', expediente.id), {
        correo: (user.email || '').toLowerCase(),
        pacienteId: expediente.id,
        notas: { ...notas, [rutEj.id]: txt },
        actualizado: Date.now(),
      }, { merge: true });
      setNotaMsg('Nota guardada ✓'); setTimeout(() => setNotaMsg(''), 2500);
    } catch (e) { setNotaMsg('No se pudo guardar'); }
  };
  // Cerrar el modal del ejercicio arrastrándolo hacia abajo (mismo efecto que la ✕).
  const cerrarRutEj = () => { setRutEjDragY(0); rutEjDragRef.current = { startY: 0, dy: 0, canClose: false, dragging: false }; setRutEj(null); };
  const rutEjTouchStart = (e) => {
    const t = e.touches && e.touches[0]; if (!t) return;
    const st = rutEjModalRef.current ? rutEjModalRef.current.scrollTop : 0;
    rutEjDragRef.current = { startY: t.clientY, dy: 0, canClose: st <= 0, dragging: true };
  };
  const rutEjTouchMove = (e) => {
    const d = rutEjDragRef.current; if (!d.dragging) return;
    const t = e.touches && e.touches[0]; if (!t) return;
    const dy = t.clientY - d.startY;
    const st = rutEjModalRef.current ? rutEjModalRef.current.scrollTop : 0;
    if (dy > 0 && st <= 0) { d.canClose = true; d.dy = dy; setRutEjDragY(dy); }
    else if (d.dy !== 0) { d.dy = 0; setRutEjDragY(0); }
  };
  const rutEjTouchEnd = () => {
    const d = rutEjDragRef.current; if (!d.dragging) return;
    d.dragging = false;
    if (d.canClose && d.dy > 90) { cerrarRutEj(); }
    else { d.dy = 0; setRutEjDragY(0); }
  };
  // ¿El paciente ya registró este ejercicio HOY? (palomita; se reinicia al cambiar el día).
  const ejHechoHoy = (ej) => {
    const arr = ej && registros[ej.id];
    if (!arr || !arr.length) return false;
    const hoy = new Date().toISOString().slice(0, 10);
    return arr.some(r => r && r.fecha === hoy);
  };
  // Catálogo de imágenes (id -> imgs) para las animaciones de la rutina.
  useEffect(() => {
    if (!RUTINA_ON) return undefined;
    let vivo = true;
    fetch('/catalogo_ejercicios.json').then(r => r.json()).then(arr => {
      if (!vivo) return;
      const m = {}; arr.forEach(e => { m[e.id] = e.imgs; }); setCatRut(m); setCatFull(Array.isArray(arr) ? arr : []);
    }).catch(() => { if (vivo) setCatRut({}); });
    return () => { vivo = false; };
  }, []);

  const planes = expediente && Array.isArray(expediente.planes) ? [...expediente.planes].reverse() : [];
  const medics = expediente && Array.isArray(expediente.mediciones) ? expediente.mediciones : [];
  const ultMed = medics.length ? medics[medics.length - 1] : null;
  // Pliegues y perímetros capturados por la nutrióloga (campo medicionesManual del expediente).
  const medicManual = expediente && Array.isArray(expediente.medicionesManual) ? expediente.medicionesManual : [];
  const ultimoValor = (arr, field) => { for (let i = arr.length - 1; i >= 0; i--) { const v = arr[i] && arr[i][field]; if (typeof v === 'number' && !isNaN(v)) return v; } return null; };
  const dispManual = (field) => { const v = ultimoValor(medicManual, field); return v != null ? v : '—'; };
  const plieguesConDato = PLIEGUES_P.filter(p => medicManual.some(m => typeof m[p.k] === 'number' && !isNaN(m[p.k])));
  const perimetrosConDato = PERIMETROS_P.filter(p => medicManual.some(m => typeof m[p.k] === 'number' && !isNaN(m[p.k])));
  const hayManual = plieguesConDato.length > 0 || perimetrosConDato.length > 0;
  const ultSuma6 = ultimoValor(medicManual, 'suma6');
  // Apego = promedio de los % diarios del contador de equivalencias entre consultas
  // (con respaldo al apego manual de la bitácora). Mismo dato que ve la nutrióloga.
  const apegoData = apegoPorPeriodo(medics, expediente && expediente.seguimientoEq, expediente && expediente.bitacora);
  const ultApego = apegoData.length ? apegoData[apegoData.length - 1].apego : null;

  const tabs = [
    { id: 'inicio', label: 'Inicio', icon: <svg viewBox="0 0 24 24" strokeWidth="1.5" fill="none"><path strokeLinecap="round" strokeLinejoin="round" d="M2.25 12l8.954-8.955a1.126 1.126 0 011.591 0L21.75 12M4.5 9.75v10.125c0 .621.504 1.125 1.125 1.125H9.75v-4.875c0-.621.504-1.125 1.125-1.125h2.25c.621 0 1.125.504 1.125 1.125V21h4.125c.621 0 1.125-.504 1.125-1.125V9.75M8.25 21h8.25"/></svg> },
    { id: 'agendar', label: 'Agendar', icon: <svg viewBox="0 0 24 24" strokeWidth="1.5" fill="none"><path strokeLinecap="round" strokeLinejoin="round" d="M6.75 3v2.25M17.25 3v2.25M3 18.75V7.5a2.25 2.25 0 012.25-2.25h13.5A2.25 2.25 0 0121 7.5v11.25m-18 0A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75m-18 0v-7.5A2.25 2.25 0 015.25 9h13.5A2.25 2.25 0 0121 11.25v7.5"/></svg> },
    { id: 'planes', label: 'Mis archivos', icon: <svg viewBox="0 0 24 24" strokeWidth="1.5" fill="none"><path strokeLinecap="round" strokeLinejoin="round" d="M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0 0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25m0 12.75h7.5m-7.5 3H12M10.5 2.25H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 00-9-9z"/></svg> },
    { id: 'miDia', label: 'Contador de equivalencias', icon: <svg viewBox="0 0 24 24" strokeWidth="1.5" fill="none"><path strokeLinecap="round" strokeLinejoin="round" d="M9 12.75L11.25 15 15 9.75M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/></svg> },
    { id: 'recomendaciones', label: 'Recomendaciones', icon: <svg viewBox="0 0 24 24" strokeWidth="1.5" fill="none"><path strokeLinecap="round" strokeLinejoin="round" d="M12 18v-5.25m0 0a6.01 6.01 0 001.5-.189m-1.5.189a6.01 6.01 0 01-1.5-.189m3.75 7.478a12.06 12.06 0 01-4.5 0m3.75 2.383a14.406 14.406 0 01-3 0M14.25 18v-.192c0-.983.658-1.823 1.508-2.316a7.5 7.5 0 10-7.517 0c.85.493 1.509 1.333 1.509 2.316V18"/></svg> },
    { id: 'rutina', label: 'Mi rutina', icon: <svg viewBox="0 0 24 24" strokeWidth="1.5" fill="none"><path strokeLinecap="round" strokeLinejoin="round" d="M6.75 7.5v9M4.5 9.75v4.5M17.25 7.5v9M19.5 9.75v4.5M6.75 12h10.5"/></svg> },
    { id: 'facturacion', label: 'Facturación', icon: <svg viewBox="0 0 24 24" strokeWidth="1.5" fill="none"><path strokeLinecap="round" strokeLinejoin="round" d="M7.5 3.75h9a1.5 1.5 0 011.5 1.5v13.5a1.5 1.5 0 01-1.5 1.5h-9a1.5 1.5 0 01-1.5-1.5V5.25a1.5 1.5 0 011.5-1.5z"/><path strokeLinecap="round" strokeLinejoin="round" d="M12 7.5v9"/><path strokeLinecap="round" strokeLinejoin="round" d="M14.1 9.4c0-.9-.94-1.5-2.1-1.5s-2.1.63-2.1 1.65c0 2.1 4.2 1.15 4.2 3.15 0 1.02-.94 1.65-2.1 1.65s-2.1-.6-2.1-1.5"/></svg> },
  ].filter(t => t.id !== 'facturacion' || factOn)   // oculta Facturación mientras esté en pruebas
   .filter(t => t.id !== 'rutina' || RUTINA_ON);        // oculta Mi rutina salvo REACT_APP_RUTINA_IA=true

  // Opción A: en móvil la barra muestra los principales + "Más"; los secundarios
  // (y Mi perfil) viven dentro de "Más". En escritorio (barra lateral) se ven todos.
  const PRIMARIOS = ['inicio', 'agendar', 'planes'];
  const tabsPrimarios = tabs.filter(t => PRIMARIOS.indexOf(t.id) >= 0);
  const tabsSecundarios = tabs.filter(t => PRIMARIOS.indexOf(t.id) < 0);
  const enMas = masOpen || tab === 'perfil' || tabsSecundarios.some(t => t.id === tab);
  const iconoPerfil = <svg viewBox="0 0 24 24" strokeWidth="1.5" fill="none"><path strokeLinecap="round" strokeLinejoin="round" d="M15.75 6a3.75 3.75 0 11-7.5 0 3.75 3.75 0 017.5 0zM4.501 20.118a7.5 7.5 0 0114.998 0A17.933 17.933 0 0112 21.75c-2.676 0-5.216-.584-7.499-1.632z"/></svg>;
  const badgeProx = (<span style={{ fontSize: 7.5, lineHeight: 1, color: 'var(--gold)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.2px', marginTop: 1 }}>Próximamente</span>);
  const tabBtn = (t, extra) => (
    <button key={t.id} className={`nav-item${extra ? ' ' + extra : ''}${tab === t.id ? ' active' : ''}`} onClick={() => { setTab(t.id); setMasOpen(false); }}>
      {t.icon}
      <span>{t.label}</span>
      {t.id === 'facturacion' && !facturacionActiva && badgeProx}
    </button>
  );
  const navEl = (
    <>
      <nav className="bottomnav">
        {tabsPrimarios.map(t => tabBtn(t, ''))}
        {tabsSecundarios.map(t => tabBtn(t, 'nav-deskonly'))}
        <button className={`nav-item nav-mas${enMas ? ' active' : ''}`} onClick={() => setMasOpen(o => !o)} title="Más secciones">
          <svg viewBox="0 0 24 24" strokeWidth="2" fill="none" stroke="currentColor"><circle cx="5" cy="12" r="1.4" /><circle cx="12" cy="12" r="1.4" /><circle cx="19" cy="12" r="1.4" /></svg>
          <span>Más</span>
        </button>
        <div className="nav-spacer" />
        <button className={`nav-item nav-deskonly${tab === 'perfil' ? ' active' : ''}`} onClick={() => { setTab('perfil'); setMasOpen(false); }}>
          {iconoPerfil}
          <span>Mi perfil</span>
        </button>
      </nav>
      {masOpen && (
        <>
          <div className="nav-sheet-scrim" onClick={() => setMasOpen(false)} />
          <div className="nav-sheet">
            {tabsSecundarios.map(t => (
              <button key={t.id} className={`nav-sheet-item${tab === t.id ? ' active' : ''}`} onClick={() => { setTab(t.id); setMasOpen(false); }}>
                {t.icon}<span>{t.label}</span>
                {t.id === 'facturacion' && !facturacionActiva && <span className="nav-mini">Próximamente</span>}
              </button>
            ))}
            <button className={`nav-sheet-item${tab === 'perfil' ? ' active' : ''}`} onClick={() => { setTab('perfil'); setMasOpen(false); }}>
              {iconoPerfil}<span>Mi perfil</span>
            </button>
          </div>
        </>
      )}
    </>
  );

  if (tab === 'perfil') {
    return (
      <div className="app">
        <Topbar role="paciente" user={user} onPerfil={() => setTab('perfil')} />
        <div className="content">
          <PerfilPaciente onBack={() => setTab('inicio')} />
          <AparienciaPaciente expediente={expediente} brandColors={colors} />
        </div>
        {navEl}
      </div>
    );
  }

  const fileToBase64 = (file) => new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] || '');
    r.onerror = reject;
    r.readAsDataURL(file);
  });

  const subirEstudio = async (file) => {
    if (!file) return;
    const url = process.env.REACT_APP_APPSCRIPT_URL;
    if (!url) { setEstudioMsg('No está configurada la conexión para subir archivos.'); return; }
    if (!expediente) { setEstudioMsg('Tu cuenta aún no está vinculada a un expediente.'); return; }
    setEstudioBusy(true); setEstudioMsg('Subiendo…');
    try {
      const b64 = await fileToBase64(file);
      const fecha = new Date().toISOString().slice(0, 10);
      const ext = (file.name.split('.').pop() || 'pdf').toLowerCase();
      const filename = 'Estudio_' + (expediente.codigo || '') + '_' + fecha + '.' + ext;
      const resp = await fetch(url, {
        method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ action: 'saveEstudio', patient: expediente.nombre || '', correo: (expediente.correo || user.email || ''), filename, mime: file.type || 'application/pdf', fileBase64: b64 }),
        redirect: 'follow',
      });
      const data = await resp.json().catch(() => null);
      if (!data || !data.ok || !data.link) throw new Error((data && data.error) || 'No se recibió el enlace del archivo.');
      const arr = [...(expediente.estudios || []), { nombre: file.name || filename, fecha, link: data.link }];
      await updateDoc(doc(db, 'pacientes', expediente.id), { estudios: arr });
      setEstudioMsg('Estudio cargado ✓');
    } catch (e) { setEstudioMsg('No se pudo cargar: ' + e.message); }
    setEstudioBusy(false);
    if (estudioInputRef.current) estudioInputRef.current.value = '';
  };

  // Subidor genérico para ISAK e InBody (mismo comportamiento que estudios, a su carpeta/arreglo).
  const UPLOAD_CFG = {
    isak:   { action: 'saveISAK',   campo: 'isak',           prefijo: 'ISAK' },
    inbody: { action: 'leerInBody', campo: 'inbodyArchivos', prefijo: 'InBody' },
  };
  const subirArchivoExtra = async (file, tipo) => {
    if (!file) return;
    const cfg = UPLOAD_CFG[tipo];
    if (!cfg) return;
    const setMsg = (m) => setUploadMsg(s => ({ ...s, [tipo]: m }));
    const url = process.env.REACT_APP_APPSCRIPT_URL;
    if (!url) { setMsg('No está configurada la conexión para subir archivos.'); return; }
    if (!expediente) { setMsg('Tu cuenta aún no está vinculada a un expediente.'); return; }
    setUploadBusy(tipo); setMsg('Subiendo…');
    try {
      const b64 = await fileToBase64(file);
      const fecha = new Date().toISOString().slice(0, 10);
      const ext = (file.name.split('.').pop() || 'pdf').toLowerCase();
      const filename = cfg.prefijo + '_' + (expediente.codigo || '') + '_' + fecha + '.' + ext;
      const resp = await fetch(url, {
        method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ action: cfg.action, patient: expediente.nombre || '', correo: (expediente.correo || user.email || ''), filename, mime: file.type || 'application/pdf', fileBase64: b64, pdfBase64: b64 }),
        redirect: 'follow',
      });
      const data = await resp.json().catch(() => null);
      if (!data || !data.ok || !data.link) throw new Error((data && data.error) || 'No se recibió el enlace del archivo.');
      const arr = [...(expediente[cfg.campo] || []), { nombre: file.name || filename, fecha, link: data.link }];
      await updateDoc(doc(db, 'pacientes', expediente.id), { [cfg.campo]: arr });
      setMsg('Archivo cargado ✓');
    } catch (e) { setMsg('No se pudo cargar: ' + e.message); }
    setUploadBusy('');
    const ref = tipo === 'isak' ? isakInputRef : inbodyInputRef;
    if (ref.current) ref.current.value = '';
  };

  // Fila con botón de subida (misma apariencia que la de estudios).
  const uploadUI = (tipo, label, aceptaImagen) => {
    const ref = tipo === 'isak' ? isakInputRef : inbodyInputRef;
    const busy = uploadBusy === tipo;
    const msg = uploadMsg[tipo];
    return (
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
        <input ref={ref} type="file" accept={aceptaImagen ? 'application/pdf,image/*' : 'application/pdf'} style={{ display: 'none' }}
          onChange={e => subirArchivoExtra(e.target.files && e.target.files[0], tipo)} />
        <button onClick={() => ref.current && ref.current.click()} disabled={busy || !expediente}
          style={{ background: 'var(--gold)', color: '#fff', border: 'none', borderRadius: 8, padding: '8px 16px', fontSize: 13, fontWeight: 700, cursor: (busy || !expediente) ? 'default' : 'pointer', opacity: (busy || !expediente) ? 0.6 : 1, fontFamily: 'var(--font)' }}>
          {busy ? 'Subiendo…' : label}
        </button>
        {msg ? <span style={{ fontSize: 12.5, color: 'var(--stone)' }}>{msg}</span> : null}
      </div>
    );
  };

  const secHeader = (id, titulo) => (
    <button onClick={() => toggleSec(id)}
      style={{ width: '100%', background: 'var(--dark)', color: '#fff', fontWeight: 700, fontSize: 14, padding: '10px 14px', borderRadius: 10, letterSpacing: 0.3, border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontFamily: 'var(--font)' }}>
      <span>{titulo}</span>
      <span style={{ display: 'inline-block', transition: 'transform .15s', transform: secAbierta[id] ? 'rotate(90deg)' : 'none', fontSize: 12 }}>▸</span>
    </button>
  );
  const listaArchivos = (items, vacio, etiqueta) => {
    const arr = Array.isArray(items) ? [...items].reverse() : [];
    if (arr.length === 0) return <div className="empty-state">{vacio}</div>;
    return arr.map((r, i) => (
      <div className="cita-item" key={i}>
        <div style={{ width: 40, height: 40, borderRadius: 8, background: 'var(--dark)', color: 'var(--gold)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 10, fontWeight: 700, flexShrink: 0 }}>PDF</div>
        <div style={{ flex: 1, marginLeft: 12 }}>
          <div className="cita-nombre">{r.nombre || etiqueta}</div>
          <div className="cita-motivo">{r.fecha ? fmtFecha(r.fecha) : ''}</div>
        </div>
        {r.link
          ? <button onClick={() => abrirArchivo(r.link, r.nombre || etiqueta)} style={{ background: 'var(--gold)', color: '#fff', border: 'none', cursor: 'pointer', fontFamily: 'var(--font)', padding: '8px 16px', borderRadius: 8, fontSize: 13, fontWeight: 700, whiteSpace: 'nowrap' }}>Abrir</button>
          : <span style={{ fontSize: 11, color: 'var(--stone)' }}>Sin archivo</span>}
      </div>
    ));
  };

  return (
    <div className="app">
      {pagoMsg && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(20,16,12,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16, zIndex: 1000 }} onClick={() => setPagoMsg('')}>
          <div onClick={e => e.stopPropagation()} style={{ background: '#fff', borderRadius: 16, padding: '24px 22px', maxWidth: 380, width: '100%', textAlign: 'center', boxShadow: '0 18px 50px rgba(0,0,0,0.3)' }}>
            <div style={{ fontSize: 16, fontWeight: 800, color: 'var(--dark)', marginBottom: 8 }}>Pago</div>
            <p style={{ fontSize: 14, lineHeight: 1.6, color: 'var(--dark)', margin: 0 }}>{pagoMsg}</p>
            <button onClick={() => setPagoMsg('')} style={{ marginTop: 16, background: 'var(--gold)', color: 'var(--pine)', border: 'none', borderRadius: 11, padding: '11px 22px', fontSize: 14, fontWeight: 800, cursor: 'pointer', fontFamily: 'var(--font)' }}>Entendido</button>
          </div>
        </div>
      )}
      {visor && (
        <div style={{ position: 'fixed', inset: 0, background: 'var(--dark)', zIndex: 2000, display: 'flex', flexDirection: 'column' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: 'calc(env(safe-area-inset-top, 0px) + 12px) max(16px, env(safe-area-inset-right, 0px)) 12px max(16px, env(safe-area-inset-left, 0px))', background: 'var(--dark)', borderBottom: '1px solid rgba(255,255,255,0.12)', flexShrink: 0 }}>
            <span style={{ color: 'var(--cream)', fontFamily: 'var(--font)', fontSize: 14, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{visor.nombre}</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
              <a href={visor.url} target="_blank" rel="noreferrer" style={{ background: 'transparent', color: 'var(--cream)', border: '1px solid rgba(255,255,255,0.3)', borderRadius: 8, padding: '7px 12px', fontSize: 12.5, fontWeight: 700, textDecoration: 'none', fontFamily: 'var(--font)', whiteSpace: 'nowrap' }}>Abrir ↗</a>
              <button onClick={() => setVisor(null)}
                style={{ background: 'var(--gold)', color: 'var(--pine)', border: 'none', borderRadius: 8, padding: '8px 16px', fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: 'var(--font)' }}>
                ✕ Cerrar
              </button>
            </div>
          </div>
          {ES_IOS ? (
            <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 16, padding: 28, background: 'var(--cream)', textAlign: 'center' }}>
              <div style={{ fontSize: 44, lineHeight: 1 }}>📄</div>
              <div style={{ fontSize: 15.5, fontWeight: 800, color: 'var(--dark)', maxWidth: 300 }}>{visor.nombre}</div>
              <div style={{ fontSize: 13.5, color: 'var(--stone)', lineHeight: 1.55, maxWidth: 300 }}>En iPhone, el documento se abre en una vista aparte para que lo veas completo. Al terminar, regresas a la app.</div>
              <a href={visor.url} target="_blank" rel="noreferrer" style={{ background: 'var(--gold)', color: 'var(--pine)', textDecoration: 'none', fontWeight: 800, fontSize: 15, padding: '14px 28px', borderRadius: 12, fontFamily: 'var(--font)', marginTop: 4 }}>Abrir documento ↗</a>
            </div>
          ) : (
            <iframe
              title={visor.nombre}
              src={visor.url}
              style={{ flex: 1, width: '100%', border: 'none', background: '#fff' }}
              sandbox="allow-scripts allow-same-origin"
              allow="autoplay"
            />
          )}
        </div>
      )}
      {visorMsg && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(20,16,12,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16, zIndex: 2100 }} onClick={() => setVisorMsg('')}>
          <div onClick={e => e.stopPropagation()} style={{ background: '#fff', borderRadius: 16, padding: '24px 22px', maxWidth: 380, width: '100%', textAlign: 'center', boxShadow: '0 18px 50px rgba(0,0,0,0.3)' }}>
            <div style={{ fontSize: 16, fontWeight: 800, color: 'var(--dark)', marginBottom: 8 }}>Documento</div>
            <p style={{ fontSize: 14, lineHeight: 1.6, color: 'var(--dark)', margin: 0 }}>{visorMsg}</p>
            <button onClick={() => setVisorMsg('')} style={{ marginTop: 16, background: 'var(--gold)', color: 'var(--pine)', border: 'none', borderRadius: 11, padding: '11px 22px', fontSize: 14, fontWeight: 800, cursor: 'pointer', fontFamily: 'var(--font)' }}>Entendido</button>
          </div>
        </div>
      )}
      <Topbar role="paciente" user={user} onPerfil={() => setTab('perfil')} />

      <div className="content">
        {tab === 'inicio' && (
          <>
            <h1 style={{ fontSize: 30, fontWeight: 800, color: 'var(--dark)', margin: '4px 4px 16px', fontFamily: 'var(--font)', letterSpacing: 0.2 }}>¡Hola, {nombre}!</h1>
            <div className="card">
              <div className="card-title">Próximas citas</div>
              {proxima ? (
                <div className="cita-item" style={{ paddingTop: 0, flexDirection: 'column', alignItems: 'stretch', gap: 10 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                    <div className="cita-hora">{proxima.hora}</div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="cita-nombre">{proxima.tipoNombre || proxima.motivo}</div>
                      <div className="cita-motivo">Tu próxima cita · {fmtFecha(proxima.fecha)}</div>
                    </div>
                    <span className={`badge b-${proxima.estado === 'confirmada' ? 'confirm' : proxima.estado === 'cancelada' ? 'cancel' : 'pending'}`}>{proxima.estado}</span>
                  </div>
                  {(proxima.estadoPago || proxima.estado !== 'cancelada') && (
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                      {proxima.estadoPago ? (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                          <span style={{ padding: '2px 9px', borderRadius: 999, fontSize: 11, fontWeight: 700, background: proxima.estadoPago === 'pagado' ? '#E9F1ED' : '#F7EAE5', color: proxima.estadoPago === 'pagado' ? '#3E6B5B' : 'var(--danger)' }}>
                            {proxima.estadoPago === 'pagado' ? 'Pagado' : 'Pendiente de pago'}
                          </span>
                          {proxima.metodoPago && METODO_LABEL[proxima.metodoPago] && proxima.estadoPago !== 'pagado' && (
                            <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--stone)' }}>· {METODO_LABEL[proxima.metodoPago]}</span>
                          )}
                        </span>
                      ) : <span />}
                      {proxima.estado !== 'cancelada' && (
                        <button onClick={() => setModalCita(proxima)} title="Cancelar o reagendar"
                          style={{ padding: '5px 10px', background: 'transparent', border: '1px solid var(--danger)', borderRadius: 8, fontSize: 11, fontWeight: 600, color: 'var(--danger)', cursor: 'pointer', fontFamily: 'var(--font)', flexShrink: 0 }}>
                          Cancelar
                        </button>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <div className="empty-state">No tienes citas próximas</div>
              )}
            </div>

            {tieneSaldo && (
              <div className="card">
                <div className="card-title">Tus consultas de paquete</div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 12 }}>
                  {['normal', 'deportiva'].map(f => (
                    saldoResumen[f].lotes.length ? (
                      <div key={f} style={{ background: 'var(--cream)', borderRadius: 12, padding: '12px 14px' }}>
                        <div style={{ fontSize: 10.5, fontWeight: 800, letterSpacing: 0.5, textTransform: 'uppercase', color: 'var(--stone)' }}>{familiaLabel(f)}</div>
                        <div style={{ fontSize: 30, fontWeight: 800, color: 'var(--dark)', lineHeight: 1.1 }}>{saldoResumen[f].disponible}<span style={{ fontSize: 12, fontWeight: 600, color: 'var(--stone)' }}> disponible{saldoResumen[f].disponible === 1 ? '' : 's'}</span></div>
                        {(() => {
                          const venc = saldoResumen[f].lotes.map(l => venceDeLote(l)).filter(Boolean).sort();
                          return venc.length
                            ? <div style={{ fontSize: 12, color: 'var(--stone)', marginTop: 2 }}>Próximo vencimiento: {new Date(venc[0]).toLocaleDateString('es-MX', { day: '2-digit', month: 'short', year: 'numeric' })}</div>
                            : <div style={{ fontSize: 12, color: 'var(--stone)', marginTop: 2 }}>Vence a partir de tu 1ª consulta.</div>;
                        })()}
                      </div>
                    ) : null
                  ))}
                </div>
              </div>
            )}


            <h2 style={D.section}>Tu progreso</h2>
            <div style={D.grid}>
              <div style={D.tile}>
                <div style={D.tileTitle}>Peso</div>
                <div style={D.tileValue}>{ultMed && typeof ultMed.peso === 'number' ? ultMed.peso : '—'}<span style={D.tileUnit}> kg</span></div>
                <Linea data={medics} field="peso" color="var(--gold)" unit="" />
              </div>
              <div style={D.tile}>
                <div style={D.tileTitle}>% de grasa</div>
                <div style={D.tileValue}>{ultMed && typeof ultMed.grasa === 'number' ? ultMed.grasa : '—'}<span style={D.tileUnit}> %</span></div>
                <Linea data={medics} field="grasa" color="var(--stone)" unit="" />
              </div>
              <div style={D.tile}>
                <div style={D.tileTitle}>Masa muscular</div>
                <div style={D.tileValue}>{ultMed && typeof ultMed.musculo === 'number' ? ultMed.musculo : '—'}<span style={D.tileUnit}> kg</span></div>
                <Linea data={medics} field="musculo" color="var(--sage)" unit="" />
              </div>
              <div style={D.tile}>
                <div style={D.tileTitle}>Masa grasa</div>
                <div style={D.tileValue}>{ultMed && typeof ultMed.grasaKg === 'number' ? ultMed.grasaKg : '—'}<span style={D.tileUnit}> kg</span></div>
                <Linea data={medics} field="grasaKg" color="var(--danger)" unit="" />
              </div>
              <div style={D.tile}>
                <div style={D.tileTitle}>Grasa visceral</div>
                <div style={D.tileValue}>{ultMed && typeof ultMed.visceral === 'number' ? ultMed.visceral : '—'}</div>
                <Linea data={medics} field="visceral" color="var(--ink)" unit="" />
              </div>
              <div style={D.tile}>
                <div style={D.tileTitle}>Agua corporal total</div>
                <div style={D.tileValue}>{ultMed && typeof ultMed.agua === 'number' ? ultMed.agua : '—'}<span style={D.tileUnit}> L</span></div>
                <Linea data={medics} field="agua" color="#5B7C99" unit="" />
              </div>
              <div style={D.tile}>
                <div style={D.tileTitle}>Apego al plan</div>
                <div style={D.tileValue}>{ultApego != null ? ultApego : '—'}<span style={D.tileUnit}> %</span></div>
                <Linea data={apegoData} field="apego" color="#3E6B5B" unit="%" />
              </div>
            </div>

            {hayManual && (
              <>
                {plieguesConDato.length > 0 && (
                  <>
                    <h2 style={D.section}>Pliegues cutáneos <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--stone)' }}>(mm)</span></h2>
                    {typeof ultSuma6 === 'number' && (
                      <div style={{ background: 'var(--dark)', color: '#fff', borderRadius: 14, padding: '14px 16px', margin: '0 4px 12px', display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                        <span style={{ fontSize: 13, fontWeight: 600, color: '#E7DECF' }}>Sumatoria de 6 pliegues</span>
                        <span style={{ fontSize: 24, fontWeight: 800 }}>{ultSuma6}<span style={{ fontSize: 12, fontWeight: 600, color: '#C9BEB4' }}> mm</span></span>
                      </div>
                    )}
                    <div style={D.grid}>
                      {plieguesConDato.map((p, i) => (
                        <div key={p.k} style={D.tile}>
                          <div style={D.tileTitle}>{p.l}</div>
                          <div style={D.tileValue}>{dispManual(p.k)}<span style={D.tileUnit}> mm</span></div>
                          <Linea data={medicManual} field={p.k} color={ANTRO_COLORS_P[i % ANTRO_COLORS_P.length]} unit="" />
                        </div>
                      ))}
                    </div>
                  </>
                )}
                {perimetrosConDato.length > 0 && (
                  <>
                    <h2 style={D.section}>Perímetros <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--stone)' }}>(cm)</span></h2>
                    <div style={D.grid}>
                      {perimetrosConDato.map((p, i) => (
                        <div key={p.k} style={D.tile}>
                          <div style={D.tileTitle}>{p.l}</div>
                          <div style={D.tileValue}>{dispManual(p.k)}<span style={D.tileUnit}> cm</span></div>
                          <Linea data={medicManual} field={p.k} color={ANTRO_COLORS_P[i % ANTRO_COLORS_P.length]} unit="" />
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </>
            )}

            <h2 style={D.section}>Accesos rápidos</h2>
            <div style={D.gridAcc}>
              <button style={D.access} onClick={() => setTab('agendar')}>
                {IconAgendar}
                <span style={D.accessLabel}>Agendar cita</span>
                <span style={D.accessSub}>Reserva tu próxima consulta</span>
              </button>
              <button style={D.access} onClick={() => setTab('planes')}>
                {IconPlan}
                <span style={D.accessLabel}>Mis archivos</span>
                <span style={D.accessSub}>Consulta tus archivos relevantes</span>
              </button>
              <button style={D.access} onClick={() => setTab('recomendaciones')}>
                {IconRecom}
                <span style={D.accessLabel}>Recomendaciones</span>
                <span style={D.accessSub}>Consejos para tu proceso</span>
              </button>
            </div>
          </>
        )}

        {tab === 'agendar' && (
          <>
            <Agenda isNutri={false} reagendarDe={reagendando} onReagendado={() => { setReagendando(null); setTab('inicio'); }} onSolicitarCancelar={(c) => setModalCita(c)} />
            {COBROS_ON && paquetesCfg.length > 0 && (
              <div className="card">
                <div style={{ fontSize: 10.5, fontWeight: 800, letterSpacing: '0.6px', textTransform: 'uppercase', color: 'var(--gold)', marginBottom: 4 }}>Recordatorio</div>
                <div className="card-title">Aprovecha un paquete de consultas</div>
                <div style={{ fontSize: 12.5, color: 'var(--stone)', marginBottom: 12, lineHeight: 1.5 }}>En lugar de pagar una sola consulta, puedes comprar un paquete y ahorrar. Paga en línea y tus consultas se agregan al instante; la vigencia empieza a correr desde tu primera consulta.</div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 12 }}>
                  {paquetesCfg.map(pk => (
                    <div key={pk.id} style={{ border: '1px solid var(--border)', borderRadius: 12, padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 6 }}>
                      <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--dark)' }}>{pk.nombre}</div>
                      <div style={{ fontSize: 12, color: 'var(--stone)' }}>{pk.consultas} consultas · {familiaLabel(pk.familia)} · vigencia {pk.vigenciaMeses} meses</div>
                      <div style={{ fontSize: 22, fontWeight: 800, color: 'var(--dark)' }}>{'$' + Number(pk.precio || 0).toLocaleString('es-MX')}</div>
                      <button onClick={() => comprarPaquete(pk)} disabled={compraBusy === pk.id}
                        style={{ marginTop: 4, background: 'var(--gold)', color: '#fff', border: 'none', borderRadius: 9, padding: '9px 12px', fontWeight: 700, fontSize: 13, cursor: 'pointer', fontFamily: 'var(--font)' }}>
                        {compraBusy === pk.id ? 'Redirigiendo…' : 'Comprar'}
                      </button>
                    </div>
                  ))}
                </div>
                {compraMsg && <div style={{ fontSize: 12.5, color: 'var(--stone)', marginTop: 10 }}>{compraMsg}</div>}
              </div>
            )}
          </>
        )}

        {tab === 'miDia' && (
          <>
            <button onClick={() => setTab('inicio')}
              style={{ background: '#fff', border: '0.5px solid var(--border)', color: 'var(--dark)', fontFamily: 'var(--font)', fontSize: 13, fontWeight: 600, cursor: 'pointer', padding: '7px 14px', borderRadius: 8, marginBottom: 14 }}>
              ← Atrás
            </button>
            {expediente && expediente.plan ? (
              <ContadorEquivalencias
                expedienteId={expediente.id}
                plan={expediente.plan}
                seguimiento={expediente.seguimientoEq}
              />
            ) : (
              <div className="card">
                <div className="empty-state">
                  <div style={{ fontSize: '32px', marginBottom: '0.5rem' }}>🍎</div>
                  Aquí podrás llevar la cuenta de tus equivalencias del día en cuanto tu nutrióloga genere tu plan.
                </div>
              </div>
            )}
          </>
        )}

        {tab === 'planes' && (
          <div className="card">
            <button onClick={() => setTab('inicio')}
              style={{ background: '#fff', border: '0.5px solid var(--border)', color: 'var(--dark)', fontFamily: 'var(--font)', fontSize: 13, fontWeight: 600, cursor: 'pointer', padding: '7px 14px', borderRadius: 8, marginBottom: 14 }}>
              ← Atrás
            </button>

            <div style={{ marginBottom: 12 }}>
              {secHeader('plan', 'Mi plan alimenticio')}
              {secAbierta.plan && (
                <div style={{ marginTop: 14 }}>
                  {expediente && expediente.plan && expediente.plan.totales && (
                    <div style={{ background: 'var(--cream)', borderRadius: '10px', padding: '12px 14px', marginBottom: '14px' }}>
                      <div style={{ fontSize: '11px', color: 'var(--stone)', textTransform: 'uppercase', letterSpacing: '0.4px', fontWeight: 600 }}>Tu plan</div>
                      <div style={{ fontSize: '15px', color: 'var(--dark)', fontWeight: 700, marginTop: '2px' }}>
                        {expediente.plan.totales.kcal} kcal al día
                      </div>
                      <div style={{ fontSize: '12px', color: 'var(--stone)', marginTop: '2px' }}>
                        HC {expediente.plan.totales.hc} g · Proteína {expediente.plan.totales.prot} g · Grasa {expediente.plan.totales.lip} g
                      </div>
                    </div>
                  )}
                  {!expediente ? (
                    <div className="empty-state">
                      <div style={{ fontSize: '32px', marginBottom: '0.5rem' }}>🥗</div>
                      Aún no hay un plan vinculado a esta cuenta.<br />
                      Pídele a tu nutrióloga que registre tu correo: <strong>{user.email}</strong>
                    </div>
                  ) : planes.length === 0 ? (
                    <div className="empty-state">
                      <div style={{ fontSize: '32px', marginBottom: '0.5rem' }}>🥗</div>
                      Tu plan estará disponible aquí en cuanto tu nutrióloga lo genere.
                    </div>
                  ) : (
                    planes.map((p, i) => (
                      <div className="cita-item" key={i}>
                        <div style={{ width: '40px', height: '40px', borderRadius: '8px', background: 'var(--dark)', color: 'var(--gold)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '10px', fontWeight: 700, flexShrink: 0 }}>PDF</div>
                        <div style={{ flex: 1, marginLeft: '12px' }}>
                          <div className="cita-nombre">{p.nombre || 'Plan nutricional'}</div>
                          <div className="cita-motivo">{p.fecha ? fmtFecha(p.fecha) : ''}</div>
                        </div>
                        {p.link
                          ? <button onClick={() => abrirArchivo(p.link, p.nombre || 'Plan nutricional')} style={{ background: 'var(--gold)', color: '#fff', border: 'none', cursor: 'pointer', fontFamily: 'var(--font)', padding: '8px 16px', borderRadius: '8px', fontSize: '13px', fontWeight: 700, whiteSpace: 'nowrap' }}>Abrir</button>
                          : <span style={{ fontSize: '11px', color: 'var(--stone)' }}>Sin archivo</span>}
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>

            {DEPORTIVO_ON && (
              <div style={{ marginBottom: 12 }}>
                {secHeader('deportivo', 'Mi plan deportivo')}
                {secAbierta.deportivo && <div style={{ marginTop: 14 }}>{listaArchivos(expediente && expediente.planesDeportivos, 'Tu plan deportivo estará disponible aquí en cuanto tu nutrióloga lo genere.', 'Plan deportivo')}</div>}
              </div>
            )}

            <div style={{ marginBottom: 12 }}>
              {secHeader('isak', 'Reportes ISAK')}
              {secAbierta.isak && <div style={{ marginTop: 14 }}>{uploadUI('isak', '+ Subir reporte ISAK (PDF)', false)}{listaArchivos(expediente && expediente.isak, 'Aún no tienes reportes ISAK.', 'Reporte ISAK')}</div>}
            </div>

            <div style={{ marginBottom: 12 }}>
              {secHeader('inbody', 'InBody')}
              {secAbierta.inbody && <div style={{ marginTop: 14 }}>{uploadUI('inbody', '+ Subir InBody (PDF o imagen)', true)}{listaArchivos(expediente && expediente.inbodyArchivos, 'Aún no tienes reportes InBody.', 'Reporte InBody')}</div>}
            </div>

            <div>
              {secHeader('estudios', 'Estudios clínicos')}
              {secAbierta.estudios && (
                <div style={{ marginTop: 14 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
                    <input ref={estudioInputRef} type="file" accept="application/pdf,image/*" style={{ display: 'none' }}
                      onChange={e => subirEstudio(e.target.files && e.target.files[0])} />
                    <button onClick={() => estudioInputRef.current && estudioInputRef.current.click()} disabled={estudioBusy || !expediente}
                      style={{ background: 'var(--gold)', color: '#fff', border: 'none', borderRadius: 8, padding: '8px 16px', fontSize: 13, fontWeight: 700, cursor: (estudioBusy || !expediente) ? 'default' : 'pointer', opacity: (estudioBusy || !expediente) ? 0.6 : 1, fontFamily: 'var(--font)' }}>
                      {estudioBusy ? 'Subiendo…' : '+ Subir estudio (PDF o imagen)'}
                    </button>
                    {estudioMsg ? <span style={{ fontSize: 12.5, color: 'var(--stone)' }}>{estudioMsg}</span> : null}
                  </div>
                  {listaArchivos(expediente && expediente.estudios, 'Aún no tienes estudios clínicos.', 'Estudio clínico')}
                </div>
              )}
            </div>
          </div>
        )}

        {tab === 'recomendaciones' && (
          <div className="card">
            <button onClick={() => setTab('inicio')}
              style={{ background: '#fff', border: '0.5px solid var(--border)', color: 'var(--dark)', fontFamily: 'var(--font)', fontSize: 13, fontWeight: 600, cursor: 'pointer', padding: '7px 14px', borderRadius: 8, marginBottom: 14 }}>
              ← Atrás
            </button>
            <div className="card-title">Recomendaciones</div>
            <div style={{ margin: '4px 0 14px', display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 12.5, color: 'var(--stone)' }}>Genera el PDF de cada recomendación con su botón.</span>
              {recoPdfMsg && <span style={{ fontSize: 12, color: 'var(--stone)' }}>{recoPdfMsg}</span>}
            </div>
            {(!expediente || !Array.isArray(expediente.recomendaciones) || expediente.recomendaciones.length === 0) ? (
              <div className="empty-state">
                <div style={{ fontSize: '32px', marginBottom: '0.5rem' }}>💡</div>
                Aún no tienes recomendaciones. Tu nutrióloga las publicará aquí cuando las tenga listas.
              </div>
            ) : (
              [...expediente.recomendaciones].reverse().map((r, i) => {
                const secs = [['estudios', 'Estudios'], ['suplementos', 'Suplementos'], ['ejercicio', 'Ejercicio'], ['hidratacion', 'Hidratación'], ['generales', 'Generales']]
                  .filter(([k]) => (r[k] || '').toString().trim());
                return (
                <div key={i} style={{ border: '0.5px solid var(--border)', borderRadius: 10, padding: '12px 14px', marginBottom: 10, background: 'var(--cream)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
                    <div style={{ flex: 1 }}>
                      <div style={{ fontSize: 10.5, color: 'var(--stone)', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.3px', marginBottom: 5 }}>{fmtSello(r.fecha)}</div>
                      {secs.length > 0
                        ? secs.map(([k, t]) => (
                          <div key={k} style={{ marginTop: 7 }}>
                            <div style={{ fontSize: 10.5, color: 'var(--gold)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.4px', marginBottom: 2 }}>{t}</div>
                            <div className="reco-rich" style={{ fontSize: 13.5, color: 'var(--dark)', lineHeight: 1.55, whiteSpace: 'pre-wrap' }} dangerouslySetInnerHTML={{ __html: renderRich(r[k]) }} />
                          </div>))
                        : <div className="reco-rich" style={{ fontSize: 13.5, color: 'var(--dark)', lineHeight: 1.55, whiteSpace: 'pre-wrap' }} dangerouslySetInnerHTML={{ __html: renderRich(r.texto) }} />}
                      {SUPLE_BIBLIOTECA && r.suplementacionTabla && Array.isArray(r.suplementacionTabla.items)
                        && r.suplementacionTabla.items.filter(it => it && (it.nombre || it.dosis || it.img)).length > 0 && (
                        <div style={{ marginTop: 10 }}>
                          <div style={{ fontSize: 10.5, color: 'var(--gold)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.4px', marginBottom: 6 }}>Suplementación</div>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                            {r.suplementacionTabla.items.filter(it => it && (it.nombre || it.dosis || it.img)).map((it, j) => (
                              <div key={j} style={{ display: 'flex', gap: 10, alignItems: 'center', background: 'var(--card)', border: '0.5px solid var(--border)', borderRadius: 9, padding: 8 }}>
                                {it.img
                                  ? <img src={it.img} alt="" style={{ width: 46, height: 46, objectFit: 'cover', borderRadius: 7, border: '1px solid var(--border)', flexShrink: 0 }} />
                                  : <div style={{ width: 46, height: 46, borderRadius: 7, border: '1px dashed var(--border)', flexShrink: 0 }} />}
                                <div style={{ flex: 1, minWidth: 0 }}>
                                  <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--dark)' }}>{it.nombre}{it.marca ? ` · ${it.marca}` : ''}</div>
                                  {it.dosis && <div style={{ fontSize: 12.5, color: 'var(--ink)', marginTop: 1 }}>{it.dosis}{it.frecuencia ? ` · ${it.frecuencia}` : ''}{it.horario ? ` · ${it.horario}` : ''}</div>}
                                  {(it.donde || '').toString().trim() && (
                                    <div style={{ fontSize: 11.5, color: 'var(--gold)', fontWeight: 600, marginTop: 3, wordBreak: 'break-word' }}>
                                      Dónde comprar: {_esUrlSup(it.donde)
                                        ? <a href={it.donde} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--gold)' }}>{it.donde.replace(/^https?:\/\//i, '')}</a>
                                        : it.donde}
                                    </div>
                                  )}
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flexShrink: 0 }}>
                      <button onClick={() => generarPDFReco(r, false)} title="Ver esta recomendación en la app (sin enviar correo)"
                        style={{ background: 'var(--gold)', color: '#fff', border: 'none', fontFamily: 'var(--font)', fontSize: 12, fontWeight: 700, cursor: 'pointer', padding: '6px 14px', borderRadius: 8, whiteSpace: 'nowrap' }}>
                        Abrir
                      </button>
                      <button onClick={() => generarPDFReco(r, true)} title="Enviar el PDF de esta recomendación a tu correo"
                        style={{ background: '#221C16', color: 'var(--cream)', border: 'none', fontFamily: 'var(--font)', fontSize: 12, fontWeight: 600, cursor: 'pointer', padding: '6px 14px', borderRadius: 8, whiteSpace: 'nowrap' }}>
                        PDF
                      </button>
                    </div>
                  </div>
                </div>
                );
              })
            )}
          </div>
        )}

        {tab === 'rutina' && RUTINA_ON && (
          <RutinaBoundary>
            <button onClick={() => setTab('inicio')} style={{ background: '#fff', border: '0.5px solid var(--border)', color: 'var(--dark)', fontFamily: 'var(--font)', fontSize: 13, fontWeight: 600, cursor: 'pointer', padding: '7px 14px', borderRadius: 8, marginBottom: 14 }}>← Atrás</button>
            <h1 style={{ fontSize: 26, fontWeight: 800, color: 'var(--dark)', margin: '2px 4px 14px', fontFamily: 'var(--font)' }}>Mi rutina</h1>
            {!rutina ? (
              <div className="card"><div className="empty-state"><div style={{ fontSize: '32px', marginBottom: '0.5rem' }}>🏋️</div>Tu nutrióloga aún no te ha asignado una rutina de entrenamiento.</div></div>
            ) : (() => {
              const idx = Math.min(rutDia, rutina.dias.length - 1);
              const dia = rutina.dias[idx] || rutina.dias[0];
              return (
                <>
                  <SafeBlock><Somatocarta porEjercicio={registros} rutina={rutina} titulo="Mi somatocarta" /></SafeBlock>
                  <div style={{ display: 'flex', gap: 6, overflowX: 'auto', marginBottom: 12, paddingBottom: 2 }}>
                    {rutina.dias.map((d, i) => (
                      <button key={i} onClick={() => setRutDia(i)} style={{ whiteSpace: 'nowrap', padding: '8px 12px', border: '1px solid var(--border)', background: i === idx ? 'var(--dark)' : '#fff', color: i === idx ? '#fff' : 'var(--stone)', borderRadius: 20, fontSize: 12, fontWeight: 700, cursor: 'pointer', fontFamily: 'var(--font)' }}>{d.dia || ('Día ' + (i + 1))}</button>
                    ))}
                  </div>
                  <div className="card">
                    <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--gold)', marginBottom: 10 }}>{dia.foco || ''}</div>
                    {(dia.ejercicios || []).map((e, i) => {
                      const hecho = ejHechoHoy(e);
                      return (
                      <div key={i} onClick={() => { setRutEj(e); setNuevoReg(filasVacias(nFilasSerie(e.series))); setRutEjDragY(0); setNotaEdit(notas[e.id] || ''); setNotaMsg(''); setEquipoSel(''); setVarianteSel(null); setVarPicker(false); setVarQ(''); }} style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '8px 6px', borderBottom: '0.5px solid var(--border)', cursor: 'pointer', background: hecho ? 'var(--accent2-soft)' : 'transparent', borderRadius: hecho ? 10 : 0 }}>
                        <AnimEj imgs={catRut && catRut[e.id]} />
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--dark)' }}>{e.nombre}</div>
                          <div style={{ fontSize: 11.5, color: 'var(--stone)', marginTop: 2 }}>{e.series} × {e.reps}{e.descanso ? ' · ' + e.descanso : ''}</div>
                        </div>
                        {hecho
                          ? <span style={{ color: 'var(--ok-fg)', fontSize: 17, fontWeight: 800, lineHeight: 1 }}>✓</span>
                          : <span style={{ color: 'var(--gold)', fontSize: 14 }}>▶</span>}
                      </div>
                      );
                    })}
                    <div style={{ fontSize: 11, color: 'var(--stone)', textAlign: 'center', marginTop: 10 }}>Toca un ejercicio para ver cómo se hace</div>
                  </div>
                </>
              );
            })()}
            {rutEj && (
              <div className="modal-overlay" style={{ zIndex: 2000 }} onClick={ev => { if (ev.target === ev.currentTarget) cerrarRutEj(); }}>
                <div className="modal" ref={rutEjModalRef}
                  onTouchStart={rutEjTouchStart} onTouchMove={rutEjTouchMove} onTouchEnd={rutEjTouchEnd}
                  style={{ maxWidth: 460, transform: rutEjDragY ? `translateY(${rutEjDragY}px)` : undefined, transition: rutEjDragRef.current.dragging ? 'none' : 'transform 0.25s ease', touchAction: 'pan-y' }}>
                  <div style={{ width: 40, height: 5, borderRadius: 3, background: 'var(--border)', margin: '-6px auto 10px', opacity: 0.85 }} />
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                    <b style={{ fontSize: 16, color: 'var(--dark)' }}>{rutEj.nombre}</b>
                    <span onClick={() => cerrarRutEj()} style={{ fontSize: 22, color: 'var(--stone)', cursor: 'pointer', lineHeight: 1 }}>✕</span>
                  </div>
                  <AnimEj imgs={catRut && catRut[rutEj.id]} fill />
                  <div style={{ display: 'flex', gap: 8, margin: '12px 0' }}>
                    <div style={{ flex: 1, background: '#fff', border: '0.5px solid var(--border)', borderRadius: 11, padding: 9, textAlign: 'center' }}><b style={{ display: 'block', fontSize: 17, fontWeight: 800, color: 'var(--dark)' }}>{rutEj.series}</b><span style={{ fontSize: 9, color: 'var(--stone)', textTransform: 'uppercase' }}>Series</span></div>
                    <div style={{ flex: 1, background: '#fff', border: '0.5px solid var(--border)', borderRadius: 11, padding: 9, textAlign: 'center' }}><b style={{ display: 'block', fontSize: 17, fontWeight: 800, color: 'var(--dark)' }}>{rutEj.reps}</b><span style={{ fontSize: 9, color: 'var(--stone)', textTransform: 'uppercase' }}>Reps</span></div>
                    <div style={{ flex: 1, background: '#fff', border: '0.5px solid var(--border)', borderRadius: 11, padding: 9, textAlign: 'center' }}><b style={{ display: 'block', fontSize: 17, fontWeight: 800, color: 'var(--dark)' }}>{rutEj.descanso || '—'}</b><span style={{ fontSize: 9, color: 'var(--stone)', textTransform: 'uppercase' }}>Descanso</span></div>
                  </div>
                  {rutEj.cue && (<>
                    <div style={{ fontSize: 10, fontWeight: 800, color: 'var(--stone)', textTransform: 'uppercase', marginBottom: 4 }}>Cómo hacerlo</div>
                    <div style={{ background: '#fff', border: '0.5px solid var(--border)', borderRadius: 11, padding: '11px 13px', fontSize: 13, lineHeight: 1.5, color: 'var(--dark)' }}>{rutEj.cue}</div>
                  </>)}
                  <div style={{ marginTop: 14, borderTop: '1px solid var(--border)', paddingTop: 12 }}>
                    <div style={{ fontSize: 10, fontWeight: 800, color: 'var(--stone)', textTransform: 'uppercase', marginBottom: 6 }}>Registra lo que hiciste hoy</div>
                    {nuevoReg.map((sx, i) => {
                      // Serie anterior: su valor aparece en gris (placeholder) y se autocompleta al enfocar el renglón vacío.
                      const pesoPrev = i > 0 ? nuevoReg[i - 1].peso : '';
                      const repsPrev = i > 0 ? nuevoReg[i - 1].reps : '';
                      const phReps = repsPrev || (i === 0 && rutEj.reps ? String(rutEj.reps) : 'Reps');
                      return (
                        <div key={i} style={{ display: 'flex', gap: 8, marginBottom: 6, alignItems: 'center' }}>
                          <span style={{ fontSize: 11, color: 'var(--stone)', width: 52 }}>Serie {i + 1}</span>
                          <input placeholder={pesoPrev || 'Peso (kg)'} inputMode="decimal" value={sx.peso}
                            onFocus={() => { if (!sx.peso && pesoPrev) setNuevoReg(a => a.map((x, k) => k === i ? { ...x, peso: pesoPrev } : x)); }}
                            onChange={e => { const v = e.target.value; setNuevoReg(a => a.map((x, k) => k === i ? { ...x, peso: v } : x)); }}
                            style={{ flex: 1, minWidth: 0, padding: '8px 10px', border: '1px solid var(--border)', borderRadius: 9, fontSize: 13 }} />
                          <input placeholder={phReps} inputMode="numeric" value={sx.reps}
                            onFocus={() => { if (!sx.reps && repsPrev) setNuevoReg(a => a.map((x, k) => k === i ? { ...x, reps: repsPrev } : x)); }}
                            onChange={e => { const v = e.target.value; setNuevoReg(a => a.map((x, k) => k === i ? { ...x, reps: v } : x)); }}
                            style={{ flex: 1, minWidth: 0, padding: '8px 10px', border: '1px solid var(--border)', borderRadius: 9, fontSize: 13 }} />
                          {nuevoReg.length > 1 && <span onClick={() => setNuevoReg(a => a.filter((_, k) => k !== i))} style={{ color: 'var(--danger)', cursor: 'pointer', fontSize: 16 }}>✕</span>}
                        </div>
                      );
                    })}
                    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, margin: '10px 0 4px' }}>
                      <span style={{ fontSize: 11, color: 'var(--stone)', marginRight: 2 }}>Equipo:</span>
                      {[['barra', 'Barra'], ['mancuerna', 'Mancuerna'], ['maquina', 'Máquina']].map(([k, lbl]) => (
                        <button key={k} type="button" onClick={() => setEquipoSel(equipoSel === k ? '' : k)}
                          style={{ fontSize: 12, fontWeight: 700, cursor: 'pointer', borderRadius: 20, padding: '5px 11px', fontFamily: 'var(--font)', border: '1px solid ' + (equipoSel === k ? 'var(--gold)' : 'var(--border)'), background: equipoSel === k ? 'var(--gold)' : '#fff', color: equipoSel === k ? '#fff' : 'var(--stone)' }}>{lbl}</button>
                      ))}
                    </div>
                    <div style={{ marginBottom: 8 }}>
                      {varianteSel
                        ? <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, color: 'var(--dark)', background: 'var(--accent2-soft)', border: '1px solid var(--border)', borderRadius: 9, padding: '7px 10px' }}>
                            <span style={{ flex: 1, minWidth: 0 }}>🔁 Hice en su lugar: <b>{varianteSel.nombre}</b></span>
                            <span onClick={() => setVarianteSel(null)} style={{ color: 'var(--danger)', cursor: 'pointer', fontWeight: 800 }}>Quitar</span>
                          </div>
                        : <button type="button" onClick={() => { setVarPicker(v => !v); setVarQ(''); }} style={{ background: '#fff', border: '1px dashed var(--border)', color: 'var(--stone)', borderRadius: 9, padding: '8px 12px', fontSize: 12.5, fontWeight: 700, cursor: 'pointer', fontFamily: 'var(--font)', width: '100%' }}>🔁 Hice otro ejercicio en su lugar</button>}
                      {varPicker && !varianteSel && (
                        <div style={{ marginTop: 8, border: '1px solid var(--border)', borderRadius: 11, padding: 10, background: '#fff' }}>
                          <input value={varQ} onChange={e => setVarQ(e.target.value)} placeholder="Busca el ejercicio que hiciste…"
                            style={{ width: '100%', boxSizing: 'border-box', padding: '8px 10px', border: '1px solid var(--border)', borderRadius: 9, fontSize: 13, marginBottom: 8 }} />
                          <div style={{ maxHeight: 200, overflowY: 'auto' }}>
                            {(catFull || []).filter(c => varQ.trim().length >= 2 && c.nombre && c.nombre.toLowerCase().includes(varQ.toLowerCase())).slice(0, 40).map(c => (
                              <div key={c.id} onClick={() => { setVarianteSel({ id: c.id, nombre: c.nombre }); setVarPicker(false); }} style={{ padding: '8px 6px', borderBottom: '0.5px solid var(--border)', fontSize: 13, color: 'var(--dark)', cursor: 'pointer' }}>
                                {c.nombre}{c.musculo ? <span style={{ color: 'var(--stone)', fontSize: 11 }}> · {c.musculo}</span> : null}
                              </div>
                            ))}
                            {varQ.trim().length < 2 && <div style={{ fontSize: 11.5, color: 'var(--stone)', padding: '6px 2px' }}>Escribe al menos 2 letras para buscar.</div>}
                          </div>
                        </div>
                      )}
                    </div>
                    <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
                      <button onClick={() => setNuevoReg(a => [...a, { peso: '', reps: '' }])} style={{ flex: 1, background: '#fff', border: '1px dashed var(--gold)', color: 'var(--gold)', borderRadius: 9, padding: '9px', fontSize: 12.5, fontWeight: 700, cursor: 'pointer', fontFamily: 'var(--font)' }}>+ Serie extra</button>
                      <button onClick={guardarRegistro} style={{ flex: 2, background: 'var(--gold)', color: '#fff', border: 'none', borderRadius: 9, padding: '9px', fontSize: 13, fontWeight: 800, cursor: 'pointer', fontFamily: 'var(--font)' }}>Guardar lo de hoy</button>
                    </div>
                  </div>
                  <div style={{ marginTop: 14, borderTop: '1px solid var(--border)', paddingTop: 12 }}>
                    <div style={{ fontSize: 10, fontWeight: 800, color: 'var(--stone)', textTransform: 'uppercase', marginBottom: 6 }}>Mis notas de este ejercicio</div>
                    <textarea value={notaEdit} onChange={e => setNotaEdit(e.target.value)} rows={3} maxLength={600}
                      placeholder="Ej. usé agarre más cerrado, me molestó el hombro, la próxima subir peso…"
                      style={{ width: '100%', boxSizing: 'border-box', padding: '9px 11px', border: '1px solid var(--border)', borderRadius: 9, fontSize: 13, fontFamily: 'var(--font)', resize: 'vertical', color: 'var(--dark)', background: '#fff' }} />
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 6 }}>
                      <button onClick={guardarNota} style={{ background: '#fff', border: '1px solid var(--gold)', color: 'var(--gold)', borderRadius: 9, padding: '8px 14px', fontSize: 12.5, fontWeight: 700, cursor: 'pointer', fontFamily: 'var(--font)' }}>Guardar nota</button>
                      {notaMsg && <span style={{ fontSize: 12, color: 'var(--ok-fg)', fontWeight: 700 }}>{notaMsg}</span>}
                      <span style={{ fontSize: 10.5, color: 'var(--stone)', marginLeft: 'auto' }}>La ve tu nutrióloga</span>
                    </div>
                  </div>
                  {registros[rutEj.id] && registros[rutEj.id].length > 0 && (
                    <TarjetasRegistro sesiones={registros[rutEj.id]} titulo="Mis registros anteriores" />
                  )}
                </div>
              </div>
            )}
          </RutinaBoundary>
        )}

        {tab === 'facturacion' && factOn && (
          <FacturacionView email={user.email} citas={citas} creditos={creditos} />
        )}
        {creditoAretia() && (
          <div style={{ textAlign: 'center', fontSize: 11, color: 'var(--stone)', margin: '26px 0 10px', opacity: 0.85 }}>con tecnología de <b>Aretia</b></div>
        )}
      </div>

      {modalCita && (
        <div onClick={cerrarModal}
          style={{ position: 'fixed', inset: 0, background: 'rgba(26,22,18,0.5)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <div onClick={e => e.stopPropagation()}
            style={{ background: '#fff', borderRadius: 16, width: '100%', maxWidth: 360, padding: '22px 20px', fontFamily: 'var(--font)' }}>

            {!confirmarCancel ? (
              <>
                <div style={{ fontSize: 16, fontWeight: 700, color: 'var(--dark)', marginBottom: 6 }}>¿Cancelar o reagendar tu cita?</div>
                <div style={{ fontSize: 12.5, color: 'var(--stone)', lineHeight: 1.5, marginBottom: 16 }}>
                  {fmtFecha(modalCita.fecha)} a las {modalCita.hora}.
                </div>

                {!puedeReagendar(modalCita) && (
                  <div style={{ background: '#fbeae6', color: 'var(--danger)', fontSize: 11.5, padding: '9px 11px', borderRadius: 8, marginBottom: 14, lineHeight: 1.45 }}>
                    Ya no es posible reagendar: falta menos de 24 h para tu cita. Según las políticas, una cancelación a destiempo o inasistencia se penaliza con el importe total de la consulta.
                  </div>
                )}

                <button onClick={iniciarReagendar} disabled={!puedeReagendar(modalCita)}
                  style={{ width: '100%', boxSizing: 'border-box', borderRadius: 10, padding: 12, fontSize: 13, fontWeight: 600, fontFamily: 'var(--font)', marginBottom: 9, cursor: puedeReagendar(modalCita) ? 'pointer' : 'not-allowed', border: 'none', background: puedeReagendar(modalCita) ? 'var(--gold)' : 'var(--border)', color: puedeReagendar(modalCita) ? '#fff' : 'var(--stone)' }}>
                  Reagendar
                </button>
                <button onClick={pedirConfirmacion}
                  style={{ width: '100%', boxSizing: 'border-box', borderRadius: 10, padding: 12, fontSize: 13, fontWeight: 600, fontFamily: 'var(--font)', marginBottom: 9, cursor: 'pointer', background: 'transparent', border: '1px solid var(--danger)', color: 'var(--danger)' }}>
                  Cancelar cita
                </button>
                <button onClick={cerrarModal}
                  style={{ width: '100%', boxSizing: 'border-box', borderRadius: 10, padding: 10, fontSize: 12.5, fontFamily: 'var(--font)', cursor: 'pointer', background: 'transparent', border: 'none', color: 'var(--stone)' }}>
                  Volver
                </button>
              </>
            ) : (
              <>
                <div style={{ fontSize: 16, fontWeight: 700, color: 'var(--dark)', marginBottom: 6 }}>¿Seguro que deseas cancelar?</div>
                <div style={{ fontSize: 12.5, color: 'var(--stone)', lineHeight: 1.5, marginBottom: 16 }}>
                  Cancelarás tu cita del {fmtFecha(modalCita.fecha)} a las {modalCita.hora}. Esta acción no se puede deshacer.
                </div>
                <button onClick={confirmarCancelar}
                  style={{ width: '100%', boxSizing: 'border-box', borderRadius: 10, padding: 12, fontSize: 13, fontWeight: 700, fontFamily: 'var(--font)', marginBottom: 9, cursor: 'pointer', background: 'var(--danger)', border: 'none', color: '#fff' }}>
                  Sí, cancelar mi cita
                </button>
                <button onClick={() => setConfirmarCancel(false)}
                  style={{ width: '100%', boxSizing: 'border-box', borderRadius: 10, padding: 12, fontSize: 13, fontWeight: 600, fontFamily: 'var(--font)', cursor: 'pointer', background: 'transparent', border: '1px solid var(--border)', color: 'var(--stone)' }}>
                  No, volver
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {navEl}
    </div>
  );
}
